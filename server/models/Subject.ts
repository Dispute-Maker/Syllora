import mongoose, { Schema, Types } from 'mongoose';

export interface Unit {
  unitNumber: number;
  title: string;
  topics: string[];
}

export interface Subject {
  slug: string;
  courseId: Types.ObjectId;
  code: string;
  name: string;
  semester: number;
  isElective: boolean;
  isProvisional?: boolean;
  electiveGroup?: string;
  units: Unit[];
  description: string;
  books?: string[];
  referenceBooks?: string[];
  practicals?: string[];
  syllabusPdfUrl?: string;
}

const unitSchema = new Schema<Unit>(
  {
    unitNumber: { type: Number, required: true, min: 1, validate: Number.isInteger },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    topics: {
      type: [{ type: String, trim: true, maxlength: 300 }],
      default: []
    }
  },
  { _id: false }
);

const subjectSchema = new Schema<Subject>(
  {
    slug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      maxlength: 120
    },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    code: { type: String, required: true, trim: true, maxlength: 40 },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    semester: { type: Number, required: true, min: 1, validate: Number.isInteger },
    isElective: { type: Boolean, required: true, default: false },
    isProvisional: { type: Boolean, default: false },
    electiveGroup: { type: String, trim: true, maxlength: 120 },
    units: {
      type: [unitSchema],
      default: [],
      validate: {
        validator: (units: Unit[]) =>
          new Set(units.map(unit => unit.unitNumber)).size === units.length,
        message: 'Unit numbers must be unique within a subject.'
      }
    },
    description: { type: String, required: true, trim: true, maxlength: 4000 },
    books: { type: [{ type: String, trim: true, maxlength: 500 }], default: undefined },
    referenceBooks: { type: [{ type: String, trim: true, maxlength: 500 }], default: undefined },
    practicals: { type: [{ type: String, trim: true, maxlength: 500 }], default: undefined },
    syllabusPdfUrl: { type: String, trim: true, maxlength: 2048 }
  },
  { timestamps: true }
);

subjectSchema.index({ slug: 1 }, { unique: true, name: 'subject_slug_unique' });
subjectSchema.index(
  { courseId: 1, code: 1 },
  { unique: true, name: 'subject_course_code_unique' }
);
subjectSchema.index(
  { courseId: 1, semester: 1 },
  { name: 'subject_course_semester' }
);

const SubjectModel = mongoose.models.Subject || mongoose.model<Subject>('Subject', subjectSchema);

export default SubjectModel;
