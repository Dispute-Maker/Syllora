import bcrypt from 'bcrypt';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { Types } from 'mongoose';
import type { UserProfile } from '../../src/types';
import CourseModel, { type Course } from '../models/Course';
import UserModel, { type User, type UserRole, type UserStatus } from '../models/User';
import { ApiError } from '../middleware/apiError';

export interface AuthCourseRecord {
  id: string;
  slug: string;
  code: string;
  name: string;
  status: Course['status'];
  semesters: number[];
}

export interface AuthUserRecord {
  id: string;
  name: string;
  email: string;
  studentId?: string;
  collegeName?: string;
  passwordHash?: string;
  role: UserRole;
  courseId?: string;
  semester?: number;
  avatarUrl?: string;
  status: UserStatus;
}

export type NewAuthUser = Omit<
  AuthUserRecord,
  'id' | 'role' | 'status' | 'passwordHash'
> & { passwordHash: string };

export interface ProfileUpdateInput {
  name?: string;
  collegeName?: string;
  semester?: number;
}

export interface AuthRepository {
  findCourseBySlug(slug: string): Promise<AuthCourseRecord | null>;
  findCourseById(id: string): Promise<AuthCourseRecord | null>;
  findUserByEmail(email: string, includePasswordHash?: boolean): Promise<AuthUserRecord | null>;
  findUserById(id: string): Promise<AuthUserRecord | null>;
  createUser(user: NewAuthUser): Promise<AuthUserRecord>;
  updateUserById(id: string, update: ProfileUpdateInput): Promise<AuthUserRecord | null>;
}

export interface RegisterInput {
  name: string;
  email: string;
  studentId?: string;
  collegeName?: string;
  courseId?: string;
  semester?: number;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
  rememberMe: boolean;
}

export interface AuthSession {
  user: UserProfile;
  token: string;
  rememberMe: boolean;
}

export interface AuthenticatedPrincipal {
  user: UserProfile;
  role: UserRole;
}

export interface AuthService {
  register(input: RegisterInput): Promise<AuthSession>;
  login(input: LoginInput): Promise<AuthSession>;
  authenticate(token: string): Promise<UserProfile | null>;
  authenticatePrincipal(token: string): Promise<AuthenticatedPrincipal | null>;
  updateProfile(userId: string, input: ProfileUpdateInput): Promise<UserProfile>;
}

function toAuthCourse(course: Course & { _id: Types.ObjectId }): AuthCourseRecord {
  return {
    id: course._id.toString(),
    slug: course.slug,
    code: course.code,
    name: course.name,
    status: course.status,
    semesters: course.semesters.map((semester) => semester.number),
  };
}

function toAuthUser(user: User & { _id: Types.ObjectId }): AuthUserRecord {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    studentId: user.studentId,
    collegeName: user.collegeName,
    passwordHash: typeof user.passwordHash === 'string' ? user.passwordHash : undefined,
    role: user.role,
    courseId: user.courseId?.toString(),
    semester: user.semester,
    avatarUrl: user.avatarUrl,
    status: user.status,
  };
}

const mongooseAuthRepository: AuthRepository = {
  async findCourseBySlug(slug) {
    const course = await CourseModel.findOne({ slug }).exec();
    return course ? toAuthCourse(course) : null;
  },

  async findCourseById(id) {
    if (!id || !Types.ObjectId.isValid(id)) {
      return null;
    }
    const course = await CourseModel.findById(id).exec();
    return course ? toAuthCourse(course) : null;
  },

  async findUserByEmail(email, includePasswordHash = false) {
    let query = UserModel.findOne({ email });
    if (includePasswordHash) {
      query = query.select('+passwordHash');
    }
    const user = await query.exec();
    return user ? toAuthUser(user) : null;
  },

  async findUserById(id) {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const user = await UserModel.findById(id).exec();
    return user ? toAuthUser(user) : null;
  },

  async createUser(input) {
    const user = await UserModel.create({
      ...input,
      ...(input.courseId ? { courseId: new Types.ObjectId(input.courseId) } : {}),
    });
    return toAuthUser(user);
  },

  async updateUserById(id, update) {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const user = await UserModel.findById(id).exec();
    if (!user) {
      return null;
    }
    if (update.name !== undefined) {
      user.name = update.name;
    }
    if (update.collegeName !== undefined) {
      user.collegeName = update.collegeName;
    }
    if (update.semester !== undefined) {
      user.semester = update.semester;
    }
    await user.save();
    return toAuthUser(user);
  },
};

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  );
}

function createSafeProfile(user: AuthUserRecord, course?: AuthCourseRecord | null): UserProfile {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    ...(user.studentId === undefined ? {} : { studentId: user.studentId }),
    ...(course ? { course: `${course.code} (${course.name})` } : {}),
    ...(user.semester === undefined ? {} : { semester: user.semester }),
    ...(user.collegeName === undefined ? {} : { collegeName: user.collegeName }),
    avatarUrl: user.avatarUrl,
  };
}

export function createAuthService(
  repository: AuthRepository = mongooseAuthRepository,
  jwtSecret?: string,
): AuthService {
  const getJwtSecret = () => {
    const secret = jwtSecret ?? process.env.JWT_SECRET;
    if (!secret || secret.length < 32) {
      throw new Error('JWT_SECRET must be configured with at least 32 characters.');
    }
    return secret;
  };

  const createSession = (user: AuthUserRecord, profile: UserProfile, rememberMe: boolean): AuthSession => {
    const token = jwt.sign({ sub: user.id }, getJwtSecret(), {
      algorithm: 'HS256',
      audience: 'syllora-web',
      expiresIn: rememberMe ? '7d' : '12h',
      issuer: 'syllora',
    });
    return { user: profile, token, rememberMe };
  };

  const getSafeProfile = async (user: AuthUserRecord): Promise<UserProfile> => {
    const course = user.courseId
      ? await repository.findCourseById(user.courseId)
      : null;
    if (user.courseId && !course) {
      throw new ApiError(500, 'INTERNAL_ERROR', 'Unable to load the account profile.');
    }
    return createSafeProfile(user, course);
  };

  const authenticatePrincipal = async (
    token: string,
  ): Promise<AuthenticatedPrincipal | null> => {
    let payload: string | JwtPayload;
    try {
      payload = jwt.verify(token, getJwtSecret(), {
        algorithms: ['HS256'],
        audience: 'syllora-web',
        issuer: 'syllora',
      });
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) {
        return null;
      }
      throw error;
    }

    if (typeof payload === 'string' || typeof payload.sub !== 'string') {
      return null;
    }

    const user = await repository.findUserById(payload.sub);
    if (!user || user.status !== 'active') {
      return null;
    }

    return {
      user: await getSafeProfile(user),
      role: user.role,
    };
  };

  return {
    async register(input) {
      const email = input.email.trim().toLowerCase();
      if (await repository.findUserByEmail(email)) {
        throw new ApiError(409, 'EMAIL_ALREADY_REGISTERED', 'An account with this email is already registered.');
      }

      let course: AuthCourseRecord | null = null;
      if (input.courseId) {
        course = await repository.findCourseBySlug(input.courseId.trim().toLowerCase());
        if (
          !course ||
          course.status !== 'active' ||
          (input.semester !== undefined && !course.semesters.includes(input.semester))
        ) {
          throw new ApiError(
            400,
            'INVALID_COURSE_OR_SEMESTER',
            'The selected course or semester is not available for registration.',
          );
        }
      } else if (input.semester !== undefined) {
        throw new ApiError(
          400,
          'INVALID_COURSE_OR_SEMESTER',
          'A course is required when providing a semester.',
        );
      }

      const passwordHash = await bcrypt.hash(input.password, 12);
      let user: AuthUserRecord;
      try {
        user = await repository.createUser({
          name: input.name.trim(),
          email,
          passwordHash,
          ...(input.studentId === undefined
            ? {}
            : { studentId: input.studentId.trim().toUpperCase() }),
          ...(input.collegeName === undefined
            ? {}
            : { collegeName: input.collegeName.trim() }),
          ...(course ? { courseId: course.id } : {}),
          ...(input.semester === undefined ? {} : { semester: input.semester }),
        });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw new ApiError(
            409,
            'ACCOUNT_ALREADY_REGISTERED',
            'An account with these registration details already exists.',
          );
        }
        throw error;
      }

      const profile = createSafeProfile(user, course);
      return createSession(user, profile, true);
    },

    async login(input) {
      const user = await repository.findUserByEmail(input.email.trim().toLowerCase(), true);
      const passwordMatches =
        user?.passwordHash !== undefined &&
        (await bcrypt.compare(input.password, user.passwordHash));

      if (!user || !passwordMatches || user.status !== 'active') {
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
      }

      const profile = await getSafeProfile(user);
      return createSession(user, profile, input.rememberMe);
    },

    async authenticate(token) {
      const principal = await authenticatePrincipal(token);
      return principal?.user ?? null;
    },

    authenticatePrincipal,

    async updateProfile(userId, input) {
      const currentUser = await repository.findUserById(userId);
      if (!currentUser || currentUser.status !== 'active') {
        throw new ApiError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }

      if (input.semester !== undefined) {
        const course = currentUser.courseId
          ? await repository.findCourseById(currentUser.courseId)
          : null;
        if (!course || !course.semesters.includes(input.semester)) {
          throw new ApiError(
            400,
            'INVALID_SEMESTER',
            'The selected semester is not available for your registered course.',
          );
        }
      }

      const updatedUser = await repository.updateUserById(userId, input);
      if (!updatedUser || updatedUser.status !== 'active') {
        throw new ApiError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      return getSafeProfile(updatedUser);
    },
  };
}

export const authService = createAuthService();
