const mongoose = require("mongoose");
const cloudinary = require("cloudinary").v2;
const path = require("path");
const { createHash, randomUUID } = require("node:crypto");

const Resource = require("../models/Resource");
const ResourceChunk = require("../models/ResourceChunk");
const IndexingJob = require("../models/IndexingJob");
const Subject = require("../models/Subject");
const { createOutboxJob, publishOutboxJob } = require("../services/indexingOutboxService");
const resourceVersionFilter = require("../utils/resourceVersionFilter");
const {
  legacyVersionOneChunkFilter,
  otherResourceChunksFilter,
  resolveRetryActiveGeneration,
} = require("../utils/legacyResourceIndexGeneration");

const {
  normalizeDepartment,
  normalizeAcademicYear,
  normalizeSemester,
  getDepartmentValues,
  getAcademicYearValues,
  getSemesterValues,
} = require("../utils/academicNormalization");

const VALID_SEMESTERS = ["First", "Second", "Summer"];

const VALID_RESOURCE_TYPES = [
  "Lecture",
  "Summary",
  "Book",
  "Exam",
  "Other",
];

// ==================================
// Cloudinary Configuration
// ==================================

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const isCloudinaryConfigured = () =>
  Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
  );

// ==================================
// Cloudinary Helpers
// ==================================

const uploadToCloudinary = (file) =>
  new Promise((resolve, reject) => {
    if (!file?.buffer || !Buffer.isBuffer(file.buffer)) {
      return reject(
        new Error("Uploaded file buffer is missing")
      );
    }

    const extension = path
      .extname(file.originalname)
      .toLowerCase();

    const isImage = [".jpg", ".jpeg", ".png"].includes(
      extension
    );

    const resourceType = isImage ? "image" : "raw";

    const publicId =
      `resource-${Date.now()}-${Math.round(
        Math.random() * 1e9
      )}` + (isImage ? "" : extension);

    const stream = cloudinary.uploader.upload_stream(
      {
        folder: "university-hub/resources",
        public_id: publicId,
        resource_type: resourceType,
        overwrite: false,
      },
      (error, result) => {
        if (error) return reject(error);

        if (!result?.secure_url || !result?.public_id) {
          return reject(
            new Error("Invalid Cloudinary upload response")
          );
        }

        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          resourceType,
        });
      }
    );

    stream.end(file.buffer);
  });

const deleteFromCloudinary = async (
  publicId,
  resourceType = "raw"
) => {
  if (!publicId || !isCloudinaryConfigured()) return;

  try {
    await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      invalidate: true,
    });
  } catch (error) {
    console.error("Cloudinary Delete Error:", error);
  }
};

const isPdfFile = (fileName) =>
  path.extname(fileName || "").toLowerCase() === ".pdf";

const getFileContentHash = (buffer) =>
  createHash("sha256").update(buffer).digest("hex");

// ==================================
// Permissions
// ==================================

const getManagedDepartment = (user) =>
  normalizeDepartment(
    user.managedDepartment || user.department
  );

const isAllowedToManageSubject = (user, subject) => {
  if (user.role === "super_admin") {
    return true;
  }

  if (user.role !== "department_admin") {
    return false;
  }

  const managedDepartment = getManagedDepartment(user);
  const subjectDepartment = normalizeDepartment(
    subject.department
  );

  return Boolean(
    managedDepartment &&
      subjectDepartment &&
      managedDepartment === subjectDepartment
  );
};

const getSubjectForUser = async (subjectId, user) => {
  if (!mongoose.Types.ObjectId.isValid(subjectId)) {
    return {
      error: "Invalid subject ID",
      status: 400,
    };
  }

  const subject = await Subject.findById(subjectId);

  if (!subject) {
    return {
      error: "Subject not found",
      status: 404,
    };
  }

  if (!isAllowedToManageSubject(user, subject)) {
    return {
      error: "You cannot manage resources for this subject",
      status: 403,
    };
  }

  return { subject };
};

// ==================================
// Create Resource
// ==================================

const createResource = async (req, res) => {
  // Timings start after authentication and multipart parsing.
  const traceId = randomUUID();
  let start = Date.now();
  let stage = "validation";
  const mark = (nextStage) => {
    const now = Date.now();
    console.info("[resource-upload]", { traceId, stage, ms: now - start, nextStage });
    start = now;
    stage = nextStage;
  };
  let uploadedFile = null;
  let createdResource = null;
  let resourceCommitted = false;
  let indexingJob = null;

  try {
    const {
      title,
      description,
      subject: subjectId,
      academicYear,
      semester,
      type,
    } = req.body;

    if (
      typeof title !== "string" ||
      !title.trim() ||
      !subjectId ||
      !academicYear ||
      !req.file
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Title, subject, academic year and file are required",
      });
    }

    if (
      type !== undefined &&
      !VALID_RESOURCE_TYPES.includes(type)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid resource type",
      });
    }

    if (!isCloudinaryConfigured()) {
      return res.status(500).json({
        success: false,
        message: "Cloudinary is not configured",
      });
    }

    const subjectResult = await getSubjectForUser(
      subjectId,
      req.user
    );

    if (subjectResult.error) {
      return res.status(subjectResult.status).json({
        success: false,
        message: subjectResult.error,
      });
    }

    const subject = subjectResult.subject;

    const normalizedYear =
      normalizeAcademicYear(academicYear);

    const subjectYear = normalizeAcademicYear(
      subject.academicYear
    );

    if (
      !normalizedYear ||
      normalizedYear !== subjectYear
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Academic year does not match the selected subject",
      });
    }

    const resourceSemester = normalizeSemester(
      semester || subject.semester
    );

    const subjectSemester = normalizeSemester(
      subject.semester
    );

    if (
      !VALID_SEMESTERS.includes(resourceSemester) ||
      resourceSemester !== subjectSemester
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Semester does not match the selected subject",
      });
    }

    mark("cloudinary");
    uploadedFile = await uploadToCloudinary(req.file);
    mark("mongodb");

    const isPdf = isPdfFile(req.file.originalname);
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        [createdResource] = await Resource.create([{
          title: title.trim(),
          description: typeof description === "string" ? description.trim() : "",
          subject: subject._id,
          academicYear: subject.academicYear,
          semester: subject.semester,
          type: type || "Other",
          fileUrl: uploadedFile.url,
          fileName: req.file.originalname,
          filePublicId: uploadedFile.publicId,
          fileResourceType: uploadedFile.resourceType,
          uploadedBy: req.user.id,
          fileVersion: 1,
          fileContentHash: isPdf ? getFileContentHash(req.file.buffer) : "",
          indexingStatus: isPdf ? "pending" : "not_applicable",
          indexedFileVersion: null,
          indexedFileToken: "",
        }], { session });
        if (isPdf) indexingJob = await createOutboxJob({
          resourceId: createdResource._id,
          fileVersion: 1,
          fileContentHash: createdResource.fileContentHash,
          session,
        });
      });
    } finally { await session.endSession(); }
    resourceCommitted = true;
    mark("publish");

    const aiIndexing = { status: isPdf ? "pending" : "not_applicable", fileVersion: 1 };
    if (indexingJob) {
      try { await publishOutboxJob(indexingJob._id); }
      catch (publishError) { console.error("Indexing event publication deferred to Outbox reconciler:", publishError.message); }
    }

    mark("populate");
    const populatedResource = await Resource.findById(
      createdResource._id
    )
      .populate(
        "subject",
        "name code department academicYear semester"
      )
      .populate("uploadedBy", "name email");

    mark("complete");
    return res.status(201).json({
      success: true,
      message: "Resource uploaded successfully",
      resource: populatedResource,
      aiIndexing,
    });
  } catch (error) {
    mark("error");
    console.error("Create Resource Error:", error);

    if (!resourceCommitted && uploadedFile?.publicId) {
      await deleteFromCloudinary(
        uploadedFile.publicId,
        uploadedFile.resourceType
      );
    }

    return res.status(500).json({
      success: false,
      message: "Server error while uploading resource",
    });
  }
};

// ==================================
// Get All Resources
// ==================================

const getAllResources = async (req, res) => {
  try {
    const {
      subject,
      academicYear,
      semester,
      type,
    } = req.query;

    const user = req.user;
    const subjectFilter = {};

    // Student access is restricted to their own
    // department, academic year and semester.
    if (user.role === "student") {
      const department = normalizeDepartment(
        user.department
      );

      const year = normalizeAcademicYear(
        user.academicYear
      );

      const studentSemester = normalizeSemester(
        user.semester
      );

      if (
        !department ||
        !year ||
        !VALID_SEMESTERS.includes(studentSemester)
      ) {
        return res.status(200).json({
          success: true,
          count: 0,
          resources: [],
        });
      }

      const allowedSubjects = await Subject.find({
        department: {
          $in: getDepartmentValues(user.department),
        },
        academicYear: {
          $in: getAcademicYearValues(
            user.academicYear
          ),
        },
        semester: {
          $in: getSemesterValues(user.semester),
        },
      })
        .select("_id")
        .lean();

      subjectFilter.subject = {
        $in: allowedSubjects.map((item) => item._id),
      };
    } else if (user.role === "department_admin") {
      const department = getManagedDepartment(user);

      if (!department) {
        return res.status(403).json({
          success: false,
          message:
            "No department assigned to this admin",
        });
      }

      const allowedSubjects = await Subject.find({
        department: {
          $in: getDepartmentValues(
            user.managedDepartment || user.department
          ),
        },
      })
        .select("_id")
        .lean();

      subjectFilter.subject = {
        $in: allowedSubjects.map((item) => item._id),
      };
    } else if (user.role !== "super_admin") {
      return res.status(403).json({
        success: false,
        message: "Access denied",
      });
    }

    // Optional subject filter.
    if (subject) {
      if (!mongoose.Types.ObjectId.isValid(subject)) {
        return res.status(400).json({
          success: false,
          message: "Invalid subject ID",
        });
      }

      if (subjectFilter.subject) {
        const allowedIds = subjectFilter.subject.$in;

        const isAllowed = allowedIds.some(
          (id) => id.toString() === subject
        );

        if (!isAllowed) {
          return res.status(200).json({
            success: true,
            count: 0,
            resources: [],
          });
        }
      }

      subjectFilter.subject = subject;
    }

    const filter = { ...subjectFilter };

    // Optional resource type filter.
    if (type) {
      if (!VALID_RESOURCE_TYPES.includes(type)) {
        return res.status(400).json({
          success: false,
          message: "Invalid resource type",
        });
      }

      filter.type = type;
    }

    // Students cannot override their own academic year.
    const requestedYear =
      user.role === "student"
        ? user.academicYear
        : academicYear;

    // Students cannot override their own semester.
    const requestedSemester =
      user.role === "student"
        ? user.semester
        : semester;

    if (requestedYear) {
      const normalizedYear =
        normalizeAcademicYear(requestedYear);

      const yearValues =
        getAcademicYearValues(requestedYear);

      if (!normalizedYear || !yearValues.length) {
        return res.status(400).json({
          success: false,
          message: "Invalid academic year",
        });
      }

      filter.academicYear = {
        $in: yearValues,
      };
    }

    if (requestedSemester) {
      const normalizedSemester =
        normalizeSemester(requestedSemester);

      const semesterValues =
        getSemesterValues(requestedSemester);

      if (
        !VALID_SEMESTERS.includes(normalizedSemester) ||
        !semesterValues.length
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid semester",
        });
      }

      filter.semester = {
        $in: semesterValues,
      };
    }

    const resources = await Resource.find(filter)
      .populate(
        "subject",
        "name code department academicYear semester"
      )
      .populate("uploadedBy", "name")
      .sort({ createdAt: -1 })
      .lean();

    return res.status(200).json({
      success: true,
      count: resources.length,
      resources,
    });
  } catch (error) {
    console.error("Get Resources Error:", error);

    return res.status(500).json({
      success: false,
      message: "Server error while fetching resources",
    });
  }
};

// ==================================
// Update Resource
// ==================================

const updateResource = async (req, res) => {
  let uploadedFile = null;
  let databaseSaved = false;
  let indexingJob = null;

  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid resource ID",
      });
    }

    const resource = await Resource.findById(id);

    if (!resource) {
      return res.status(404).json({
        success: false,
        message: "Resource not found",
      });
    }
    const originalUpdatedAt = resource.updatedAt;

    const currentSubject = await Subject.findById(
      resource.subject
    );

    if (!currentSubject) {
      return res.status(404).json({
        success: false,
        message: "Resource subject not found",
      });
    }

    if (
      !isAllowedToManageSubject(
        req.user,
        currentSubject
      )
    ) {
      return res.status(403).json({
        success: false,
        message: "You cannot manage this resource",
      });
    }

    const nextSubjectId =
      req.body.subject || resource.subject;

    const subjectResult = await getSubjectForUser(
      nextSubjectId,
      req.user
    );

    if (subjectResult.error) {
      return res.status(subjectResult.status).json({
        success: false,
        message: subjectResult.error,
      });
    }

    const nextSubject = subjectResult.subject;

    const nextAcademicYear =
      req.body.academicYear ||
      nextSubject.academicYear;

    const nextSemester =
      req.body.semester ||
      nextSubject.semester;

    const normalizedYear =
      normalizeAcademicYear(nextAcademicYear);

    const subjectYear = normalizeAcademicYear(
      nextSubject.academicYear
    );

    if (
      !normalizedYear ||
      normalizedYear !== subjectYear
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Academic year does not match the selected subject",
      });
    }

    const normalizedSemester =
      normalizeSemester(nextSemester);

    const subjectSemester = normalizeSemester(
      nextSubject.semester
    );

    if (
      !VALID_SEMESTERS.includes(normalizedSemester) ||
      normalizedSemester !== subjectSemester
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Semester does not match the selected subject",
      });
    }

    // Validate title.
    if (req.body.title !== undefined) {
      if (
        typeof req.body.title !== "string" ||
        !req.body.title.trim()
      ) {
        return res.status(400).json({
          success: false,
          message: "Resource title cannot be empty",
        });
      }

      resource.title = req.body.title.trim();
    }

    // Validate description.
    if (req.body.description !== undefined) {
      if (typeof req.body.description !== "string") {
        return res.status(400).json({
          success: false,
          message: "Invalid resource description",
        });
      }

      resource.description =
        req.body.description.trim();
    }

    // Validate resource type.
    if (req.body.type !== undefined) {
      if (
        !VALID_RESOURCE_TYPES.includes(req.body.type)
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid resource type",
        });
      }

      resource.type = req.body.type;
    }

    const subjectChanged =
      resource.subject.toString() !==
      nextSubject._id.toString();

    const oldPublicId = resource.filePublicId;
    const oldResourceType =
      resource.fileResourceType || "raw";

    resource.subject = nextSubject._id;
    resource.academicYear = nextSubject.academicYear;
    resource.semester = nextSubject.semester;

    let aiIndexing = {
      status: "not_changed",
    };

    // Upload a replacement file when provided.
    if (req.file) {
      if (!isCloudinaryConfigured()) {
        return res.status(500).json({
          success: false,
          message: "Cloudinary is not configured",
        });
      }

      uploadedFile = await uploadToCloudinary(req.file);

      resource.fileUrl = uploadedFile.url;
      resource.fileName = req.file.originalname;
      resource.filePublicId = uploadedFile.publicId;
      resource.fileResourceType =
        uploadedFile.resourceType;
      resource.fileContentHash = isPdfFile(req.file.originalname)
        ? getFileContentHash(req.file.buffer)
        : "";
    }

    const nextIsPdf = req.file ? isPdfFile(req.file.originalname) : isPdfFile(resource.fileName);
    const needsIndex = (Boolean(req.file) || subjectChanged) && nextIsPdf;
    const disablesIndex = Boolean(req.file) && !nextIsPdf;
    const previousVersion = resource.fileVersion || 1;
    if (needsIndex) {
      if (resource.indexedFileVersion == null && !["pending", "processing"].includes(resource.indexingStatus)) {
        const legacyChunksExist = await ResourceChunk.exists({
          resource: resource._id,
          $and: [
            {
              $or: [
                { fileVersion: previousVersion },
                ...(previousVersion === 1 ? [{ fileVersion: { $exists: false } }, { fileVersion: null }] : []),
              ],
            },
            { $or: [{ indexingToken: "" }, { indexingToken: { $exists: false } }, { indexingToken: null }] },
          ],
        });
        if (resource.indexingStatus === "completed" || legacyChunksExist) {
          resource.indexedFileVersion = previousVersion;
          resource.indexedFileToken = "";
        }
      }
      resource.fileVersion = previousVersion + 1;
      resource.indexingStatus = "pending";
      resource.indexingStartedAt = null;
      resource.indexingCompletedAt = null;
      resource.indexingFailedAt = null;
      resource.indexingError = "";
      aiIndexing = { status: "pending", fileVersion: resource.fileVersion };
    } else if (disablesIndex) {
      resource.fileVersion = previousVersion + 1;
      resource.indexingStatus = "not_applicable";
      resource.indexedFileVersion = null;
      resource.indexedFileToken = "";
      resource.indexingStartedAt = null;
      resource.indexingCompletedAt = null;
      resource.indexingFailedAt = null;
      resource.indexingError = "";
      aiIndexing = { status: "not_applicable" };
    }

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const resourceChanges = resource.toObject();
        delete resourceChanges._id;
        delete resourceChanges.__v;
        delete resourceChanges.createdAt;
        resourceChanges.updatedAt = new Date();
        const saved = await Resource.updateOne(
          resourceVersionFilter(resource._id, previousVersion, { updatedAt: originalUpdatedAt }),
          { $set: resourceChanges },
          { session }
        );
        if (saved.matchedCount !== 1) throw new Error("Resource changed concurrently; retry the update");
        if (needsIndex) {
          // Fence old workers while preserving completed jobs that still carry
          // durable cleanup work for a previously active chunk generation.
          await IndexingJob.updateMany(
            { resourceId: resource._id, status: { $ne: "completed" } },
            {
              $set: {
                status: "failed",
                failedAt: new Date(),
                lastError: "Resource file version changed before indexing completed",
                outboxStatus: "published",
              },
              $unset: {
                lockOwner: 1,
                lockToken: 1,
                lockedAt: 1,
                leaseExpiresAt: 1,
                publishLockToken: 1,
                publishLeaseExpiresAt: 1,
              },
            },
            { session }
          );
        }
        if (disablesIndex) await IndexingJob.deleteMany({ resourceId: resource._id }, { session });
        if (needsIndex) {
          indexingJob = await createOutboxJob({
            resourceId: resource._id,
            fileVersion: resource.fileVersion,
            fileContentHash: resource.fileContentHash,
            session,
          });
        }
        if (subjectChanged) {
          const activeVersion = resource.indexedFileVersion ?? (resource.indexingStatus === "completed" ? previousVersion : null);
          if (activeVersion !== null) {
            await ResourceChunk.updateMany(
              { resource: resource._id, $and: [
                { $or: [{ fileVersion: activeVersion }, ...(activeVersion === 1 ? [{ fileVersion: { $exists: false } }] : [])] },
                { $or: [{ indexingToken: resource.indexedFileToken || "" }, ...(resource.indexedFileToken ? [] : [{ indexingToken: { $exists: false } }])] },
              ] },
              { $set: { subject: nextSubject._id, department: normalizeDepartment(nextSubject.department), academicYear: normalizeAcademicYear(nextSubject.academicYear), semester: normalizeSemester(nextSubject.semester) } },
              { session }
            );
          }
        }
        if (disablesIndex) await ResourceChunk.deleteMany({ resource: resource._id }, { session });
      });
      databaseSaved = true;
    } finally { await session.endSession(); }

    if (indexingJob) {
      try { await publishOutboxJob(indexingJob._id); }
      catch (publishError) { console.error("Indexing event publication deferred to Outbox reconciler:", publishError.message); }
    }

    // Keep the prior Cloudinary object until the Resource transaction commits.
    if (req.file && oldPublicId) await deleteFromCloudinary(oldPublicId, oldResourceType);

    const updatedResource = await Resource.findById(
      resource._id
    )
      .populate(
        "subject",
        "name code department academicYear semester"
      )
      .populate("uploadedBy", "name email");

    return res.status(200).json({
      success: true,
      message: "Resource updated successfully",
      resource: updatedResource,
      aiIndexing,
    });
  } catch (error) {
    console.error("Update Resource Error:", error);

    /*
     * If the database has not saved the new file reference,
     * it is safe to remove the newly uploaded Cloudinary file.
     *
     * If the database has saved it, never delete that file here.
     */
    if (!databaseSaved && uploadedFile?.publicId) {
      await deleteFromCloudinary(
        uploadedFile.publicId,
        uploadedFile.resourceType
      );
    }

    return res.status(500).json({
      success: false,
      message: "Server error while updating resource",
    });
  }
};

// ==================================
// Delete Resource
// ==================================

const deleteResource = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid resource ID",
      });
    }

    const resource = await Resource.findById(id);

    if (!resource) {
      return res.status(404).json({
        success: false,
        message: "Resource not found",
      });
    }

    const subject = await Subject.findById(
      resource.subject
    );

    if (!subject) {
      return res.status(404).json({
        success: false,
        message: "Resource subject not found",
      });
    }

    if (
      !isAllowedToManageSubject(req.user, subject)
    ) {
      return res.status(403).json({
        success: false,
        message: "You cannot delete this resource",
      });
    }

    const session = await mongoose.startSession();
    let deletedResource = null;
    try {
      await session.withTransaction(async () => {
        deletedResource = await Resource.findByIdAndDelete(id, { session });
        if (!deletedResource) throw new Error("Resource not found during deletion");
        await IndexingJob.deleteMany({ resourceId: resource._id }, { session });
        await ResourceChunk.deleteMany({ resource: resource._id }, { session });
      });
    } finally { await session.endSession(); }

    // Remove the file from Cloudinary.
    if (resource.filePublicId) {
      await deleteFromCloudinary(
        resource.filePublicId,
        resource.fileResourceType || "raw"
      );
    }

    return res.status(200).json({
      success: true,
      message: "Resource deleted successfully",
    });
  } catch (error) {
    console.error("Delete Resource Error:", error);

    return res.status(500).json({
      success: false,
      message: "Server error while deleting resource",
    });
  }
};

const getIndexingStatus = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid resource ID" });
    const resource = await Resource.findById(req.params.id).select("subject academicYear semester fileName fileVersion indexedFileVersion indexingStatus indexingStartedAt indexingCompletedAt indexingFailedAt indexingError").lean();
    if (!resource) return res.status(404).json({ success: false, message: "Resource not found" });
    const subject = await Subject.findById(resource.subject).lean();
    if (!subject) return res.status(404).json({ success: false, message: "Resource subject not found" });
    const fileVersion = Number.isInteger(resource.fileVersion) && resource.fileVersion > 0 ? resource.fileVersion : 1;
    let indexingStatus = resource.indexingStatus || "not_applicable";
    let indexedFileVersion = Number.isInteger(resource.indexedFileVersion) ? resource.indexedFileVersion : null;
    if (isPdfFile(resource.fileName) && indexedFileVersion === null && (!resource.indexingStatus || resource.indexingStatus === "completed")) {
      const legacyChunksExist = await ResourceChunk.exists({
        resource: resource._id,
        $and: [
          { $or: [{ fileVersion: 1 }, { fileVersion: { $exists: false } }, { fileVersion: null }] },
          { $or: [{ indexingToken: "" }, { indexingToken: { $exists: false } }, { indexingToken: null }] },
        ],
      });
      if (legacyChunksExist) {
        indexingStatus = "completed";
        indexedFileVersion = 1;
      }
    }
    let allowed = req.user.role === "super_admin" || (req.user.role === "department_admin" && isAllowedToManageSubject(req.user, subject));
    if (req.user.role === "student") {
      allowed = normalizeDepartment(req.user.department) === normalizeDepartment(subject.department) && normalizeAcademicYear(req.user.academicYear) === normalizeAcademicYear(resource.academicYear) && normalizeSemester(req.user.semester) === normalizeSemester(resource.semester);
    }
    if (!allowed) return res.status(403).json({ success: false, message: "Access denied" });
    return res.status(200).json({ success: true, indexing: { status: indexingStatus, fileVersion, indexedFileVersion, startedAt: resource.indexingStartedAt || null, completedAt: resource.indexingCompletedAt || null, failedAt: resource.indexingFailedAt || null, error: resource.indexingError || "" } });
  } catch (error) {
    console.error("Get Indexing Status Error:", error);
    return res.status(500).json({ success: false, message: "Unable to load indexing status" });
  }
};

const retryResourceIndexing = async (req, res) => {
  let session;
  let retryFileVersion = null;
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid resource ID" });
    const resource = await Resource.findById(req.params.id);
    if (!resource) return res.status(404).json({ success: false, message: "Resource not found" });
    const subject = await Subject.findById(resource.subject);
    if (!subject || !isAllowedToManageSubject(req.user, subject)) return res.status(403).json({ success: false, message: "You cannot manage this resource" });
    if (!isPdfFile(resource.fileName)) return res.status(400).json({ success: false, message: "Only PDF resources can be indexed" });
    session = await mongoose.startSession();
    let job;
    await session.withTransaction(async () => {
      const currentResource = await Resource.findById(resource._id).session(session).lean();
      if (!currentResource) throw new Error("Resource was deleted before indexing could be retried");
      if (currentResource.subject.toString() !== resource.subject.toString()) {
        throw new Error("Resource changed while authorization was being checked; reload and retry");
      }
      if (!isPdfFile(currentResource.fileName)) {
        throw new Error("Only PDF resources can be indexed");
      }

      const fileVersion = Number.isInteger(currentResource.fileVersion) && currentResource.fileVersion > 0
        ? currentResource.fileVersion
        : 1;
      retryFileVersion = fileVersion;
      const now = new Date();
      const activeProcessingJob = await IndexingJob.findOne({
        resourceId: currentResource._id,
        status: "processing",
        leaseExpiresAt: { $gt: now },
      }).session(session).select("_id leaseExpiresAt").lean();

      const existingJob = await IndexingJob.findOne({
        resourceId: currentResource._id,
        fileVersion,
      }).session(session).lean();
      if (existingJob && existingJob.status !== "failed") {
        const error = new Error(
          activeProcessingJob
            ? "An indexing worker currently owns a valid lease for this resource"
            : "Only failed indexing jobs can be retried"
        );
        error.code = activeProcessingJob ? "RESOURCE_INDEXING_IN_PROGRESS" : "INDEXING_JOB_NOT_FAILED";
        throw error;
      }

      const activeGeneration = await resolveRetryActiveGeneration({
        resource: currentResource,
        fileVersion,
        hasAnyChunks: Boolean(await ResourceChunk.exists({ resource: currentResource._id }).session(session)),
        hasLegacyVersionOneChunks: Boolean(await ResourceChunk.exists(
          legacyVersionOneChunkFilter(currentResource._id)
        ).session(session)),
        hasOtherChunks: Boolean(await ResourceChunk.exists(
          otherResourceChunksFilter(currentResource._id)
        ).session(session)),
        activeProcessingJob,
        now,
      });

      if (!existingJob) {
        job = await createOutboxJob({
          resourceId: currentResource._id,
          fileVersion,
          fileContentHash: currentResource.fileContentHash || "",
          session,
        });
      } else {
        job = await IndexingJob.findOneAndUpdate(
          { _id: existingJob._id, status: "failed" },
          {
            $set: {
              status: "pending",
              attemptCount: 0,
              nextAttemptAt: now,
              lastError: "",
              failedAt: null,
              fileContentHash: currentResource.fileContentHash || existingJob.fileContentHash || "",
              outboxStatus: "pending",
              publishedAt: null,
              publishEventId: randomUUID(),
              publishAttempts: 0,
              nextPublishAt: now,
              lastPublishError: "",
              publishLockToken: "",
              publishLeaseExpiresAt: null,
              lockOwner: "",
              lockToken: "",
              leaseExpiresAt: null,
              lockedAt: null,
            },
          },
          { new: true, session }
        );
        if (!job) {
          const error = new Error("Indexing job changed before retry could be claimed");
          error.code = "RESOURCE_INDEXING_IN_PROGRESS";
          throw error;
        }
      }

      const resourceConditions = currentResource.updatedAt
        ? { updatedAt: currentResource.updatedAt }
        : {};
      const resourceUpdate = await Resource.updateOne(
        resourceVersionFilter(currentResource._id, fileVersion, resourceConditions),
        {
          $set: {
            fileVersion,
            indexedFileVersion: activeGeneration.fileVersion,
            indexedFileToken: activeGeneration.indexingToken,
            fileContentHash: currentResource.fileContentHash || "",
            indexingStatus: "pending",
            indexingStartedAt: null,
            indexingCompletedAt: null,
            indexingFailedAt: null,
            indexingError: "",
          },
        },
        { session }
      );
      if (resourceUpdate.matchedCount !== 1) throw new Error("Resource file version changed; reload before retrying");
    });
    try { await publishOutboxJob(job._id); }
    catch (publishError) { console.error("Manual retry publication deferred to reconciler:", publishError.message); }
    return res.status(202).json({ success: true, indexing: { status: "pending", fileVersion: retryFileVersion || 1 } });
  } catch (error) {
    console.error("Retry Resource Indexing Error:", error);
    const conflictCodes = [
      "RESOURCE_INDEXING_IN_PROGRESS",
      "LEGACY_INDEX_GENERATION_AMBIGUOUS",
      "INDEXING_JOB_NOT_FAILED",
    ];
    const isConflict = conflictCodes.includes(error.code);
    return res.status(isConflict ? 409 : 500).json({
      success: false,
      message: isConflict
        ? error.message
        : "Unable to retry PDF indexing",
    });
  } finally { if (session) await session.endSession(); }
};

module.exports = {
  createResource,
  getAllResources,
  updateResource,
  deleteResource,
  getIndexingStatus,
  retryResourceIndexing,
};
