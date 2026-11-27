import mongoose, { Schema, Types } from 'mongoose';

export type UserRole = 'student' | 'admin';
export type UserStatus = 'active' | 'suspended';

export interface User {
  name: string;
  email: string;
  studentId?: string;
  collegeName?: string;
  passwordHash: string;
  role: UserRole;
  courseId?: Types.ObjectId;
  semester?: number;
  avatarUrl?: string;
  status: UserStatus;
}

const userSchema = new Schema<User>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    },
    studentId: { type: String, trim: true, uppercase: true, maxlength: 100 },
    collegeName: { type: String, trim: true, maxlength: 200 },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['student', 'admin'], default: 'student', required: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course' },
    semester: { type: Number, min: 1, validate: Number.isInteger },
    avatarUrl: { type: String, trim: true, maxlength: 2048 },
    status: { type: String, enum: ['active', 'suspended'], default: 'active', required: true }
  },
  { timestamps: true }
);

// Public registration must whitelist input; this guard does not protect query updates.
userSchema.pre('validate', function () {
  if (this.isNew) {
    this.role = 'student';
  }
});

userSchema.index({ email: 1 }, { unique: true, name: 'user_email_unique' });
userSchema.index(
  { collegeName: 1, studentId: 1 },
  {
    unique: true,
    name: 'user_institution_student_id_unique_when_present',
    collation: { locale: 'en', strength: 2 },
    partialFilterExpression: {
      collegeName: { $type: 'string' },
      studentId: { $type: 'string' },
    },
  }
);
userSchema.index({ courseId: 1, semester: 1 }, { name: 'user_course_semester' });

const UserModel = mongoose.models.User || mongoose.model<User>('User', userSchema);

export default UserModel;
