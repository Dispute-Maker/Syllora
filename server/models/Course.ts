import mongoose, { Schema } from 'mongoose';

export type CourseStatus = 'active' | 'coming_soon';

export interface Semester {
  number: number;
  title: string;
  description: string;
  totalCredits: number;
  syllabusPdfUrl?: string;
}

export interface Course {
  slug: string;
  code: string;
  name: string;
  duration: string;
  status: CourseStatus;
  description: string;
  semesters: Semester[];
}

const semesterSchema = new Schema<Semester>(
  {
    number: { type: Number, required: true, min: 1, validate: Number.isInteger },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    totalCredits: { type: Number, required: true, min: 0 },
    syllabusPdfUrl: { type: String, trim: true, maxlength: 2048 }
  },
  { _id: false }
);

const courseSchema = new Schema<Course>(
  {
    slug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      maxlength: 100
    },
    code: { type: String, required: true, trim: true, maxlength: 40 },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    duration: { type: String, required: true, trim: true, maxlength: 100 },
    status: { type: String, enum: ['active', 'coming_soon'], default: 'coming_soon', required: true },
    description: { type: String, required: true, trim: true, maxlength: 4000 },
    semesters: {
      type: [semesterSchema],
      default: [],
      validate: {
        validator: (semesters: Semester[]) =>
          new Set(semesters.map(semester => semester.number)).size === semesters.length,
        message: 'Semester numbers must be unique within a course.'
      }
    }
  },
  { timestamps: true }
);

courseSchema.index({ slug: 1 }, { unique: true, name: 'course_slug_unique' });
courseSchema.index({ code: 1 }, { name: 'course_code' });

const CourseModel = mongoose.models.Course || mongoose.model<Course>('Course', courseSchema);

export default CourseModel;
