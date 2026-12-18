import mongoose from "mongoose";
const { Schema } = mongoose;
const examSchema = new Schema(
    {
      _id: String,
      title: String,
      university: String,
      faculty: String,
      department: String,
      year: String,
      duration: Number,
      open: Boolean,
      mode: String, review: String,
      questions: [Schema.Types.Mixed],
    },
    { timestamps: true },
  )
const attemptSchema = new Schema(
    {
      _id: String,
      examId: { type: String, index: true },
      name: String,
      start: Number,
      end: { type: Number, index: true },
      answers: [Number],
      result: Schema.Types.Mixed,
      rev: Number,
    },
    { timestamps: true },
  )
examSchema.index({open:1,createdAt:-1})
attemptSchema.index({examId:1,"result.date":-1})

export const Exam=mongoose.model("Exam",examSchema)
export const Attempt=mongoose.model("Attempt",attemptSchema)
