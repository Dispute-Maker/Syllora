# Syllora Backend Architecture and API Contract

This document combines the approved backend architecture blueprint with the
versioned API contract. **Implemented** describes behavior present in the
repository today; **Planned** describes approved behavior that is not yet
implemented. The frontend academic catalogue is the source of truth. The
catalogue includes core subjects only: do not add labs, practicals, or electives.

## Base URL and versioning

The versioned API is served under `/api/v1`. Local frontend development uses
Vite on port `3000`, which proxies `/api` requests to the Express server on
port `3001`. A breaking API change should use a new major version prefix.

Health checks remain available at `/healthz`, `/api/health`, and `/_ah/health`;
they are operational endpoints and are not wrapped in the API success envelope.

## Existing backend architecture

The backend uses Express, TypeScript, and Mongoose. MongoDB remains the
persistence layer. The four-model architecture is sufficient:

| Model / collection | Responsibility and relationships |
| --- | --- |
| `Course` / `courses` | Course identity and metadata. Embeds ordered semester metadata. |
| `Subject` / `subjects` | Core subject belonging to a Course, with its semester and ordered, embedded units and topics. |
| `Resource` / `resources` | Notes, papers, solutions, and videos linked to a Course and Subject; may refer to related Resources. |
| `User` / `users` | Student account and role data; references the user's Course and current semester. |

Do not introduce separate Unit or Topic collections for the current product
scope. Course semesters and Subject units/topics are embedded because they are
ordered catalogue content and are read with their parent. Cross-document
relationships use Mongoose references.

### Important schema and validation decisions

- Course and Subject slugs are stable public identifiers (for example, `mca`
  and `mca-101`); preserve them when seeding or updating catalogue data.
- Course stores its code, name, duration, status, and description, and embeds
  ordered semesters (`number`, `title`, `description`, `totalCredits`, and
  optional `syllabusPdfUrl`). Semester numbers are unique within a Course.
- Subject references its Course by ObjectId and stores its code, name,
  positive semester number, description, core-subject metadata, ordered
  embedded units (`unitNumber`, title, topic strings), and optional books,
  reference books, and syllabus PDF URL. Unit numbers are unique within a
  Subject. Existing optional elective/practical fields remain for compatibility
  but must not be used to add excluded subject categories.
- `Resource.semesterId` remains a positive integer, not a slug or ObjectId. It
  is intentionally denormalized to support resource filtering without
  populating Subject. It must agree with the referenced Course and Subject.
  The existing document validation checks this relationship; future write
  services must enforce it for every update path, including query-style writes
  that do not execute document validation hooks.
- Resource supports `notes`, `pyq`, `solution`, and `video`, references Course
  and Subject by ObjectId, and may include positive integer `unitId`, topic
  metadata, exam year/session, file or video metadata, display order, and
  related Resource ObjectIds. It has `publicationStatus` (`draft` or
  `published`, defaulting to `draft`) and an optional private `storageKey` for
  future file delivery. Storage keys are excluded from normal queries and
  serializers. Published API resources exclude elective/provisional subjects
  and curated-topic records. Although the schema retains optional video/topic
  fields, they are not used to store the frontend-owned YouTube Learning
  dataset.
- User stores name, normalized email, uppercase student ID, college name,
  `passwordHash`, Course ObjectId, positive semester number, optional avatar,
  role (`student`/`admin`), and status (`active`/`suspended`). It stores only a
  password hash, excludes `passwordHash` from ordinary queries, and defaults
  role to `student`. Student ID uniqueness is case-insensitive and scoped to
  `collegeName`. Public registration must not assign the `admin` role.

Existing indexes:

- Course: unique `slug`; non-unique `code`.
- Subject: unique `slug`; unique `(courseId, code)`; `(courseId, semester)`.
- Resource: unique `slug`; `(courseId, semesterId, subjectId, type, dateAdded
  descending)` for academic listings; published academic listing compound
  index; `relatedResourceIds`; partial unique
  `(subjectId, topicId, displayOrder)` and `(subjectId, topicId,
  youtubeVideoId)` indexes for matching Resource documents; text index on
  title, description, and keywords. These Resource fields and indexes are not
  a YouTube Learning persistence plan.
- User: unique email; case-insensitive unique `(collegeName, studentId)`;
  `(courseId, semester)`.

Do not add collections solely to represent the embedded academic hierarchy.

The existing Resource serializer produces the regular flat Resource DTO.
YouTube Learning is frontend-owned and does not use the Resource serializer.

## Frontend DTO compatibility

The following describes the API mapping. The implemented catalog
serializers currently emit Course and Subject DTOs matching `src/types`; the
Resource serializer and metadata endpoints emit the ordinary flat Resource
DTO. No endpoint exposes the frontend-owned YouTube Learning dataset.

API DTOs should preserve the current frontend's stable IDs, names, codes,
semester numbering, and display order. Convert MongoDB `_id`/references into
frontend-compatible identifiers at the serializer boundary; do not expose
database internals as a requirement of the UI.

- **Course DTO:** stable `id`/slug, name and metadata, plus semesters in
  frontend display order.
- **Subject DTO:** stable `id`/slug, semester number, subject name/code,
  description and core metadata, with units, topics, and references in their
  existing order. The Course relationship is stored in MongoDB; the current
  Subject DTO does not include `courseId`, because the catalog route already
  identifies the parent Course.
- **Resource DTO:** exactly the fields exposed by the frontend `Resource` type
  and `serializeResource`: required `id`, `title`, `type`, `description`,
  `courseId`, `semesterId`, `subjectId`, `dateAdded`, and `keywords`; optional
  `unitId`, `fileUrl`, `videoUrl`, `examYear`, `examSession`,
  `relatedResourceIds`, `fileSize`, `pages`, and `authorOrSource`.
  `id` maps from the resource slug; Course, Subject, and related-resource
  ObjectId references map to slugs. `dateAdded` is an ISO date string. Stored
  `fileSize` bytes are formatted as a human-readable string. Do not include
  model-only topic metadata or `displayOrder` in this DTO. The serializer
  does not expose file URLs or private storage references while secure file
  delivery is deferred. Public video Resources may include a validated
  `videoUrl`.

YouTube Learning is not part of the backend DTO contract. Its frontend types
and data are not assembled from Course, Subject, or Resource documents.

The Subject schema retains optional compatibility fields such as `isElective`
and `practicals`, but the Syllora catalogue and seed data in this scope include
core subjects only; do not add elective, lab, or practical subjects.

Do not change the frontend academic hierarchy to match the reference syllabus
PDFs. The PDFs are reference material only; the existing frontend catalogue
remains authoritative.

## YouTube Learning — frontend-owned

### Authoritative frontend implementation

- `src/data/youtubeLearningData.ts` is the authoritative curated dataset.
- `src/types/youtubeLearning.ts` is its TypeScript type contract.
- `src/pages/YouTubeLearningPage.tsx` owns presentation and playback.

Keep YouTube Learning entirely frontend-driven. Do not migrate its topics or
videos into MongoDB, create database models or DTO assemblers for it, or add
YouTube Learning API endpoints. Preserve existing curated topics, ordered
video recommendations and alternatives, language metadata, statuses, and
placeholder behavior.

The curated map preserves each topic's ID, title, description, status, and
order. Videos retain their IDs, YouTube metadata, Hindi/English language,
primary/alternative designation, and display order. The current dataset has
10 curated Subject/unit entries, 30 curated topics, and 63 videos. Do not
reconstruct curated records from syllabus topic strings.

The frontend generates syllabus-derived placeholder topics only for units
that have no entry in `CURATED_TOPICS_MAP`. It splits each unit topic string on
commas or semicolons only when that produces two to four trimmed fragments
longer than two characters; otherwise it keeps the original string as one
topic. Split fragment titles have their first character capitalized. Generated
IDs follow `${subjectId}-u${unitNumber}-t${topicNumber}`. Generated topics have
sequential topic numbers, the existing syllabus-derived description,
`coming_soon` status, and an empty video list.

### Frontend object examples

These are examples of the frontend data/type contract, not API responses or
MongoDB documents. Keep the existing source data as-is.

Curated topic with multiple ordered videos:

```json
{
  "id": "mca-101-u1-t1",
  "subjectId": "mca-101",
  "unitNumber": 1,
  "topicNumber": 1,
  "title": "Structure of a C Program",
  "description": "Documentation section, preprocessor link directives, global declarations, main() function entry point, and subprogram execution flow in standard C.",
  "status": "available",
  "videos": [
    {
      "id": "vid-101-1-1",
      "youtubeVideoId": "HucJhUkDJuk",
      "youtubeUrl": "https://www.youtube.com/watch?v=HucJhUkDJuk",
      "title": "C_05 Structure of a C Program | Programming in C",
      "channelName": "Jenny's Lectures CS IT",
      "language": "Hindi",
      "description": "Complete breakdown of all 6 sections in a standard C program with examples and compilation rules.",
      "thumbnail": "https://img.youtube.com/vi/HucJhUkDJuk/hqdefault.jpg",
      "duration": "15:20",
      "videoType": "primary",
      "displayOrder": 1
    },
    {
      "id": "vid-101-1-2",
      "youtubeVideoId": "5SIBB589fAg",
      "youtubeUrl": "https://www.youtube.com/watch?v=5SIBB589fAg",
      "title": "Basic Structure of C Program in Hindi: C Tutorial In Hindi #4",
      "channelName": "CodeWithHarry",
      "language": "Hindi",
      "description": "Practical walkthrough of main(), header inclusions, and execution steps in VS Code and GCC.",
      "thumbnail": "https://img.youtube.com/vi/5SIBB589fAg/hqdefault.jpg",
      "duration": "11:42",
      "videoType": "alternative",
      "displayOrder": 2
    },
    {
      "id": "vid-101-1-3",
      "youtubeVideoId": "UmYNADC4n8o",
      "youtubeUrl": "https://www.youtube.com/watch?v=UmYNADC4n8o",
      "title": "Structure of a C Program | Learn C Programming Basics for Beginners",
      "channelName": "SyntaxHub",
      "language": "English",
      "description": "Clear architectural overview of syntax rules, comments, header files, and return statements.",
      "thumbnail": "https://img.youtube.com/vi/UmYNADC4n8o/hqdefault.jpg",
      "duration": "08:35",
      "videoType": "alternative",
      "displayOrder": 3
    }
  ]
}
```

Placeholder for a unit without a curated-map entry:

```json
{
  "id": "mca-101-u5-t1",
  "subjectId": "mca-101",
  "unitNumber": 5,
  "topicNumber": 1,
  "title": "Trees definitions: height, depth, order, degree, parent and child relationship",
  "description": "Official RGPV MCA syllabus curriculum topic under Unit 5 (Trees & Heaps).",
  "status": "coming_soon",
  "videos": []
}
```

Retain the actual curated IDs, titles, descriptions, statuses, and ordering
from the frontend source map.

## Resource access policy

### Existing frontend behavior

The existing frontend catalogue uses live published Resource metadata. The
backend streams private PDFs only through an authenticated same-origin route;
it does not expose B2 storage keys or permanent URLs. No course- or
semester-based file-access restriction is added.

### Implemented private file delivery

- Resource metadata remains public.
- Only published Resources are returned by list, detail, related, and Explore
  endpoints. Draft or unpublished detail requests return `404`.
- PDF preview and download of notes, previous-year papers, and solutions require
  an active authenticated session.
- Enforce authentication at the actual backend file-delivery boundary, not
  only in the UI or metadata endpoint.
- Backblaze B2 is the private S3-compatible PDF storage provider. The
  application resolves the private `storageKey` server-side and streams bytes;
  it does not expose storage keys, permanent URLs, or signed redirects.
- Preview uses inline PDF disposition; download uses attachment disposition.
  Both operations verify that the Resource is published and has active file state.
- Video embeds and other public metadata are not made login-required by this
  download policy.

## Explore search contract

### Existing frontend behavior

Explore currently searches:

- Subjects by subject name, subject code, and subject description.
- Unit/topic text by each syllabus topic and unit title.
- Mock resources by title, description, associated subject name/code, unit
  title, and keywords. Resource type is a filter, not a searched text field.

It preserves six result kinds: `subject`, `topic`, `notes`, `pyq`, `solution`,
and `video`. The current filters are semester, subject, and resource type
(including the all-types choice). The Explore page is currently scoped to the
MCA catalogue; it has no course selector. Results are appended in this order:
matching resources, matching subjects, then matching unit/topic records.
Resource entries follow the mock resource array's stable order; subjects follow
catalogue order; topic results follow Subject, unit, and topic order. Results
are not ranked or paginated. To retain this ordering over persisted data, use
stable Resource slug order, Subject semester/code order, then embedded unit
and topic order.

The three generic mock video resources are searchable. Curated YouTube Learning
videos from `CURATED_TOPICS_MAP` are **not included** in Explore search and
remain frontend-only; do not migrate them into backend Resource records.

The query is trimmed and case-insensitive. A field matches when it contains
the full query phrase or contains every whitespace-separated query term.
An empty query produces no results.

### Implemented API response

Initially return all matching results, without pagination, to preserve current
Explore behavior. Support `q`, `semester`, `subjectId`, and `type` filters.
Preserve the six result kinds and the resource → subject → topic group order,
with deterministic ordering within each group. Do not add curated YouTube
videos to Explore search without a separate product decision.

The search API returns semantic result data, not UI styling or navigation.
`badgeStyle` and `actionUrl` remain frontend presentation/navigation
responsibilities. The frontend adapter maps the API result to its existing
`SearchResultItem`, deriving those fields from the result kind and stable IDs.

Example resource result:

```json
{
  "id": "res-res-101",
  "kind": "notes",
  "title": "Unit V: Non-Linear Data Structures & Binary Search Trees",
  "description": "Comprehensive, illustrated lecture notes covering BST property, insertion, deletion, and tree traversals with C code implementations.",
  "courseId": "mca",
  "courseCode": "MCA",
  "semester": 1,
  "subjectId": "mca-101",
  "subjectName": "Programming in C with Data Structure",
  "subjectCode": "MCA 101",
  "unitNumber": 5,
  "unitTitle": "Unit 5: Trees & Heaps",
  "hasDownloadableFile": true
}
```

Example subject result:

```json
{
  "id": "sub-mca-101",
  "kind": "subject",
  "title": "MCA 101: Programming in C with Data Structure",
  "description": "Fundamentals of C programming, pointers, linear data structures, stacks, queues, lists, trees, graphs, heaps, and asymptotic algorithm complexity analysis.",
  "courseId": "mca",
  "courseCode": "MCA",
  "semester": 1,
  "subjectId": "mca-101",
  "subjectName": "Programming in C with Data Structure",
  "subjectCode": "MCA 101"
}
```

Example topic result:

```json
{
  "id": "topic-mca-101-u5",
  "kind": "topic",
  "title": "Trees definitions: height, depth, order, degree, parent and child relationship",
  "description": "Prescribed syllabus topic under Unit 5 (Trees & Heaps) for Programming in C with Data Structure.",
  "courseId": "mca",
  "courseCode": "MCA",
  "semester": 1,
  "subjectId": "mca-101",
  "subjectName": "Programming in C with Data Structure",
  "subjectCode": "MCA 101",
  "unitNumber": 5,
  "unitTitle": "Unit 5: Trees & Heaps"
}
```

PYQ, solution, notes, and generic video results use the resource-result shape
with their corresponding `kind`; subject and topic results omit download-only
fields. The frontend adapter supplies UI-only labels/styles and URLs, including
`badgeStyle` and `actionUrl`, which are intentionally absent from the API.

## API endpoint status and specification

### Implemented endpoints

| Method and route | Current behavior |
| --- | --- |
| `GET /api/v1/courses` | Lists courses using `{ data, pagination }`. |
| `GET /api/v1/courses/:courseId` | Returns a course by supported ID/slug. |
| `GET /api/v1/courses/:courseId/subjects` | Lists core subjects; optional `semester`, `page`, `limit`, and `includeProvisional=true`; returns `{ data, pagination }`. |
| `GET /api/v1/subjects/:subjectId` | Returns a subject and its embedded units/topics. |
| `GET /api/v1/resources` | Lists published Resource metadata with validated filters and pagination. |
| `GET /api/v1/resources/:resourceId` | Returns published Resource metadata by slug; no file URL or storage key. |
| `GET /api/v1/resources/:resourceId/related` | Returns published, eligible related Resources in stored relation order. |
| `GET /api/v1/explore/search` | Returns published Resource, core Subject, and embedded topic matches in the documented order. |
| `POST /api/v1/auth/register` | Creates a student account, starts a session, and returns a safe User profile. |
| `POST /api/v1/auth/login` | Verifies credentials, starts a session, and returns a safe User profile. |
| `POST /api/v1/auth/logout` | Clears the current session cookie and returns `204 No Content`. |
| `GET /api/v1/users/me` | Returns the authenticated user's safe profile. |
| `PATCH /api/v1/users/me` | Updates the authenticated user's allowed profile fields. |
| `GET /api/v1/resources/:resourceId/file` | Streams a published private PDF only for an authenticated active user. Supports inline preview and `download=1`. |
| `GET /api/v1/admin/dashboard` | Returns lifecycle-aware resource statistics and recent Admin activity. Primary Admin only. |
| `GET /api/v1/admin/resources` | Lists all Resources for Admin management with publication-status, type, course, subject, search, and pagination filters. Primary Admin only. |
| `POST /api/v1/admin/resources` | Uploads a PDF Resource (maximum 25 MB) and metadata. Primary Admin only. |
| `PATCH /api/v1/admin/resources/:resourceId` | Updates Resource metadata or publication status. Primary Admin only. |
| `PUT /api/v1/admin/resources/:resourceId/file` | Replaces the stored PDF and updates file metadata. Primary Admin only. |
| `DELETE /api/v1/admin/resources/:resourceId` | Deletes a Resource with confirmation and queues or completes private-storage cleanup. Primary Admin only. |

Catalog routes validate path/query input and use the shared response and error
conventions below. Catalog, Resource metadata, and Explore endpoints are public.
Registration, login, logout, authenticated profile read/update, and the shared
session authentication middleware are implemented. YouTube Learning API routes
are intentionally not part of the backend.

### Implemented catalog and Resource metadata endpoints

| Method and route | Purpose and contract | Access |
| --- | --- | --- |
| `GET /api/v1/courses` | Course list; optional `page` and `limit`; returns `{ data: Course[], pagination }`. | Public |
| `GET /api/v1/courses/:courseId` | Course detail by stable slug (ObjectId may remain accepted for compatibility); returns `{ data: Course }`. | Public |
| `GET /api/v1/courses/:courseId/subjects` | Core subject list; optional positive `semester`, `page`, and `limit`; `includeProvisional=true` opts in to subjects explicitly marked provisional. Semester must exist on the Course. Returns `{ data: Subject[], pagination }`. | Public |
| `GET /api/v1/subjects/:subjectId` | Subject detail, including ordered units/topics and supported references; returns `{ data: Subject }`. | Public |
| `GET /api/v1/resources` | Filters: `courseId`, `semesterId`, `subjectId`, `unitId`, `type`, `examYear`, `examSession`, and `q`; optional `page`/`limit`; returns `{ data: Resource[], pagination }`. Only published Resources linked to core, non-provisional Subjects are returned. File URLs and storage keys are omitted. | Public |
| `GET /api/v1/resources/:resourceId` | Published Resource metadata by stable slug; returns `{ data: Resource }` without a file URL or storage key. Missing, draft, or excluded Resources return `404`. | Public |
| `GET /api/v1/resources/:resourceId/related` | Published related Resource metadata in the order of the stored relation list; excludes the current Resource and ineligible related Resources; returns `{ data: Resource[] }`. | Public |
| `GET /api/v1/explore/search` | Filters: `q`, `semester`, `subjectId`, and `type`. Returns all matches as `{ data: SearchResult[] }`, without pagination; Resource results are published-only. | Public |

Resource and Subject path identifiers are validated; Resource detail paths use
stable Resource slugs. `semesterId`, `semester`, and `unitId` must be positive
integers. Resource type is one of `notes`, `pyq`, `solution`, or `video`;
Explore type is omitted/`all` or one of the six result kinds. Search text is
trimmed and bounded. Catalogue filters must resolve to valid values and
consistent Course/Subject/semester relationships. The Subject list excludes
provisional entries by default; the Courses page opts into them so provisional
Semester 4 records remain visibly marked as provisional. Resource list and Explore
queries exclude drafts, elective/provisional subjects, and curated-topic
records. Resource-list `q` matches case-insensitively against the Resource
title, description, keywords, linked Subject name/code, and linked unit title,
using the full phrase or all whitespace-separated terms. Explore keeps the
frontend's corresponding Resource/Subject/topic matching behavior and stable
result group order. Its `hasDownloadableFile` flag preserves the existing
type-based result shape; it is not a storage URL or proof that secure file
delivery is configured.

### Implemented authenticated file delivery

| Method and route | Implemented behavior | Access |
| --- | --- | --- |
| `GET /api/v1/resources/:resourceId/file` | Resolves the private B2 storage key server-side and streams a published PDF inline. Supports HTTP byte ranges. | Authenticated |
| `GET /api/v1/resources/:resourceId/file?download=1` | Streams the same published PDF as an attachment. | Authenticated |

Both forms return `401` for missing or invalid sessions, `404` for missing,
unpublished, deleted, or cleanup-pending PDF Resources, `416` for an invalid
byte range, and `503` when private storage is temporarily unavailable.
Responses are private/no-store and include `X-Content-Type-Options: nosniff`.

### Registration, login, and session endpoints

The safe User DTO maps backend profile data to the existing frontend
`UserProfile`: return MongoDB `_id` as the string `id`; resolve the stored
`courseId` Course ObjectId reference to the `course` display string, formatted
as `{code} ({name})` (for example, `MCA (Master of Computer Applications)`).
Keep `role` and `status` backend-side unless an existing feature requires them.
Never expose `password` or `passwordHash`.

| Method and route | Purpose and request/response | Access |
| --- | --- | --- |
| `POST /api/v1/auth/register` | Body: `name`, `email`, `studentId`, `collegeName`, `courseId` (Course ID/slug, e.g. `mca`), `semester`, and `password`. Creates a student account only for an active Course and valid semester; hashes the password with bcrypt and starts a remembered session. Returns `201 { data: UserProfile }`. | Public |
| `POST /api/v1/auth/login` | Body: `email`, `password`, and optional `rememberMe` (defaults to `true`). Verifies credentials and returns `200 { data: UserProfile }`; invalid credentials return `401` with a generic message. | Public |
| `POST /api/v1/auth/logout` | Clears the session cookie and returns `204 No Content`. | Public; safe to call without a session |
| `GET /api/v1/users/me` | Returns `200 { data: UserProfile }`; missing, expired, or invalid sessions return `401`. | Authenticated |
| `PATCH /api/v1/users/me` | Accepts one or more of `name`, `collegeName`, and `semester`; returns the updated `UserProfile`. Rejects all other fields and validates the semester against the user's registered Course. | Authenticated |

Registration and login set an `HttpOnly`, `SameSite=Lax` `syllora_session`
cookie scoped to `/api/v1`; it is `Secure` in production. The JWT is never
returned in the JSON body. Remembered sessions expire after 7 days; sessions
with `rememberMe: false` use a browser-session cookie and a 12-hour token.
Registration rejects duplicate email with `409`, validates all required
fields, and does not accept caller-supplied role or status. Passwords must be
8–72 UTF-8 bytes. The safe profile response contains only `id`, `name`, `email`,
`studentId`, resolved `course`, `semester`, `collegeName`, and optional
`avatarUrl`.

`PATCH /api/v1/users/me` updates only the authenticated user's `name`,
`collegeName`, and `semester`. The request must contain at least one editable
field; other fields (including email, role, status, password, and course
reference) are rejected. The selected semester must exist on the user's
registered Course. Course changes are not supported.

### Admin resource and dashboard endpoints

Admin endpoints require a valid active session and authorization for the sole
primary Admin identified by `PRIMARY_ADMIN_USER_ID`. Public registration always
creates a student account and cannot grant Admin role or status.

| Method and route | Purpose and response | Access |
| --- | --- | --- |
| `GET /api/v1/admin/dashboard` | Lifecycle-aware totals and retained recent activity. | Primary Admin |
| `GET /api/v1/admin/resources` | Paginated management list; supports publication status, type, course, subject, and search filters. | Primary Admin |
| `POST /api/v1/admin/resources` | Multipart PDF upload and metadata; PDF is limited to 25 MB. | Primary Admin |
| `PATCH /api/v1/admin/resources/:resourceId` | Validated metadata/publication update. | Primary Admin |
| `PUT /api/v1/admin/resources/:resourceId/file` | Validated PDF replacement. | Primary Admin |
| `DELETE /api/v1/admin/resources/:resourceId` | Requires `{ "confirmation": "DELETE" }`; may return `202` while cleanup is pending or `200` after immediate deletion. | Primary Admin |

Deleted records awaiting private-storage cleanup remain identifiable as
cleanup-pending, retain Admin activity history, and are excluded from active
public/published/unpublished resource views. Successful cleanup removes the
Resource record only after storage deletion succeeds.

## Success and error responses

Successful API responses use JSON with a top-level `data` property:

```json
{
  "data": {}
}
```

Endpoints that intentionally return no content may use `204 No Content`.
Explore search is deliberately unpaginated at first; the pagination convention
below applies to other list endpoints that paginate.

Errors use a consistent JSON shape:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed.",
    "details": [
      {
        "path": ["field"],
        "code": "invalid_type",
        "message": "Expected a string."
      }
    ]
  }
}
```

`details` is optional and is intended for safe, actionable client feedback.
Error responses must not include stack traces, credentials, or raw sensitive
input.

Invalid request bodies, query parameters, and path parameters return
`400 Bad Request` with code `VALIDATION_ERROR`. Malformed JSON returns
`400 Bad Request` with code `INVALID_JSON`. Validation details identify field
paths and messages without echoing submitted values.

### HTTP status conventions

- `200 OK`: successful request with a response body.
- `201 Created`: resource created successfully.
- `204 No Content`: successful operation without a response body.
- `400 Bad Request`: invalid or malformed request.
- `401 Unauthorized`: authentication is missing or invalid.
- `403 Forbidden`: the authenticated user lacks permission.
- `404 Not Found`: the requested API route or resource does not exist.
- `409 Conflict`: the request conflicts with existing data.
- `413 Payload Too Large`: the request body exceeds the configured limit.
- `429 Too Many Requests`: the client exceeded a rate limit.
- `500 Internal Server Error`: unexpected server failure.

### Pagination

Paginated list endpoints use `page` (1-based) and `limit` query parameters.
The default limit is `20`, with a maximum of `100`. Paginated responses include
`data` and a `pagination` object containing `page`, `limit`, `total`, and
`totalPages`. The approved initial Explore search response is the explicit
exception and returns every match without pagination.

### Authentication conventions

Authentication uses the `HttpOnly`, `SameSite=Lax` session cookie described
above. The shared middleware validates the existing cookie and active session;
missing or invalid sessions return `401`. Resource metadata/search is public.
The authenticated PDF file route requires the same middleware and validates
that the Resource is published and active. No course-based authorization is
added.

## Remaining decisions

- The initial Explore implementation uses the approved phrase/all-terms
  matching behavior over the current catalogue. Revisit text indexing only if
  catalogue size or measured performance requires it.
