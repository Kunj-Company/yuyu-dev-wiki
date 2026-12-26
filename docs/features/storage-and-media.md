# Storage and media

Yuyu stores user-supplied images (event and event-group covers, organisation and event-page logos, speaker photos, sponsor logos, crew photos, certificate artwork, profile pictures and the instance logo) as re-encoded WebP derivatives. The original upload is never kept. Every image is validated, decoded under a hard pixel limit in a bounded worker slot, rotated, resized, stripped of metadata and re-encoded, then written under an allow-listed, owner-scoped key. In production the bytes live in a **private** S3-compatible bucket and are served only through `GET /api/uploads/...`. In development they can live in PostgreSQL instead. An `Asset` row records every object for ownership checks, storage accounting and clean-up. Images that nothing uses any more are deleted.

## Key files

| Path | Role |
| --- | --- |
| `lib/storage/index.ts` | `uploadFile`, `downloadFile`, `deleteFile`, `deleteOrganisationObjects`, `getPublicUrl`, `isPublicDerivativeKey`, and the key patterns |
| `lib/imageValidation.ts` | Magic-byte and dimension checks, `createSafeWebpDerivative` (sharp), the certificate derivative sizes |
| `lib/imageWork.ts` | Heavy-image slots (`withHeavyImageSlot`) and in-process render caches |
| `lib/uploadUrl.ts` | `isUploadedImageUrl`, `uploadKeyFromUrl`, `isOrganisationUploadUrl`, `isUserUploadUrl`, `hasPlainUploadPath` (validate URLs saved on records) |
| `lib/uploadCleanup.ts` | `releaseUploads`, `sweepOrphanUploads`, `purgeOrganisationUploads`, `referencedUploadKeys` |
| `app/api/uploads/[...key]/route.ts` | Public delivery of derivatives |
| `app/actions/media.ts` | Organisation logo, event-page logo, profile image |
| `app/actions/event.ts` | Event cover upload (also used for event-group covers) |
| `app/actions/event-website.ts` | Speaker photo and sponsor logo uploads |
| `app/actions/crew.ts` | Crew photo upload |
| `app/actions/certificate.ts` | Certificate background and layer images |
| `app/actions/instance-branding.ts` | Instance logo (super-admin) |
| `scripts/migrate-assets-to-s3.mjs` | `npm run storage:migrate`: move database-stored assets to S3 |
| `scripts/clear-invalid-upload-urls.mjs` | One-off report and clean-up of stored image URLs of the old shape |
| `app/super-admin/storage/page.tsx` | Instance storage breakdown |

## How it works

```mermaid
flowchart LR
  U["Server Action with FormData"] --> L["upload rate limit and permission check"]
  L --> V["validateImageBytes: magic bytes and dimensions"]
  V --> Q["heavy-image slot, 2 per process"]
  Q --> D["sharp decode, max 25 MP, single frame"]
  D --> R["rotate, resize, re-encode WebP"]
  R --> K["owner-scoped key with random UUID"]
  K --> S3[("Private S3 bucket")]
  K --> A[("Asset row")]
  S3 --> G["GET /api/uploads/key"]
```

### Upload

Each upload is a Server Action. Bodies are capped at 6 MB by `serverActions.bodySizeLimit` in `next.config.ts`, and actions reject files over 5 MB (2 MB for the instance logo). The action:

1. Checks the `upload` rate-limit bucket (60 per hour per user, shared by every image upload) and the caller's permission for that resource.
2. Calls `createSafeWebpDerivative(file, { width, height, fit, ... })`. This calls `validateImageBytes`, which reads the JPEG, PNG or WebP signature and header dimensions (including the WebP VP8, VP8L and VP8X variants) before any decode. The encode then waits for one of two heavy-image slots per process (`withHeavyImageSlot`, at most two libvips threads each, up to 32 waiting, otherwise "The server is busy processing images"), because sharp shares libuv's thread pool with file reads and DNS. sharp decodes with `failOn: "warning"` and `limitInputPixels` of 25,000,000. The decoder's format must match the signature, the image must be a single frame, and the result is `.rotate()`d, resized and re-encoded with `.webp({ quality: 86, effort: 5 })` by default. Re-encoding drops EXIF and other metadata.
3. Builds a key such as `` `organisations/${org.id}/event-covers/${crypto.randomUUID()}.webp` `` and calls `uploadFile({ key, body, contentType: "image/webp", organisationId })`.
4. Stores the URL from `getPublicUrl(key)` (`<NEXT_PUBLIC_BASE_URL>/api/uploads/<key>`) on the record. When that URL is saved later, it is checked with the `lib/uploadUrl.ts` helpers, so a record can only reference uploads from its own organisation or user.

| Category (key folder) | Uploaded by | Derivative |
| --- | --- | --- |
| `event-covers` | `app/actions/event.ts` (events and event groups) | Within 2400 × 2400 |
| `organisation-logos`, `event-page-logos` | `app/actions/media.ts` | Within 1200 × 1200 |
| `event-speakers` | `app/actions/event-website.ts` | 1200 × 1200 cover crop, `attention` position |
| `event-sponsors` | `app/actions/event-website.ts` | Within 1200 × 1200 |
| `event-crew` | `app/actions/crew.ts` | 1200 × 1200 cover crop, `attention` position, never enlarged |
| `certificate-backgrounds`, `certificate-assets` | `app/actions/certificate.ts` | Within 3508 or 2000 px, lossy quality 90, effort 2 |
| `users/<id>/profile-images` | `app/actions/media.ts` | Within 1200 × 1200 |
| `instance/instance-logos` | `app/actions/instance-branding.ts` | Within 800 × 240, lossless |

### Image URL fields

An image URL saved on a record must be a **plain upload path**: `/api/uploads/<key>`, or that path on `NEXT_PUBLIC_BASE_URL`, with plain key segments and an optional extension. Dot segments, percent-encoding, backslashes, a query string and a fragment are refused (`UPLOAD_PATH` in `lib/uploadUrl.ts`), because a browser would resolve a path such as `/api/uploads/x/../../…` to a different application route. Stored values of another shape stop rendering: pages show them with `hasPlainUploadPath`, which checks the path only, so a domain change does not hide stored images. For example, crew photo URLs saved before this check show as no photo.

After deploying this change, run `node scripts/clear-invalid-upload-urls.mjs` once. It reports, per image column, the row ids whose value is not a plain upload path (never the values). With `--apply` it clears them, refusing to run without `NEXT_PUBLIC_BASE_URL`, and stops before clearing anything when more than 10% of a column (and more than 5 values) would be cleared, unless `--force` is given.

### Storage backends (`uploadFile`)

- `uploadFile` first checks that the key matches `ORGANISATION_DERIVATIVE_KEY`, `USER_DERIVATIVE_KEY` or, for the super-admin's instance logo, `INSTANCE_DERIVATIVE_KEY` (with `instance: true` and no owner). The id in an owner-scoped key must equal the `organisationId` or `userId` passed in, and `contentType` must be `image/webp`. Otherwise it throws.
- With `S3_BUCKET` and `S3_REGION` set, it sends a `PutObjectCommand` with `Cache-Control: public, max-age=31536000, immutable` and upserts an `Asset` with `provider: "s3"`.
- Without S3 in production, it throws "Private object storage is not configured.". In production, startup validation also lists `S3_BUCKET` and `S3_REGION` as required and refuses to run without them. `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` must be set together or both omitted, for an IAM role (`lib/env.ts`).
- Without S3 in development, it stores the bytes in `Asset.fileData` with `provider: "database"`.

### Delivery (`GET /api/uploads/[...key]`)

The route joins the path segments, rejects anything that is not `isPublicDerivativeKey` with a `404` (`Cache-Control: no-store`, `nosniff`), and calls `downloadFile`. That function loads the `Asset`, requires `contentType` to be `image/webp`, then reads from S3 or from `fileData`. Success responses are:

```http
Content-Type: image/webp
Content-Disposition: inline
Cross-Origin-Resource-Policy: same-site
X-Content-Type-Options: nosniff
Cache-Control: public, max-age=31536000, immutable
```

Keys contain a fresh UUID, so the immutable cache is safe: a replaced image always gets a new URL. Email and mobile responses make these URLs absolute against `NEXT_PUBLIC_BASE_URL`. Email clients that cannot show WebP get the instance logo as PNG from `/api/instance-logo/<id>.png`.

### Deleting unused uploads (`lib/uploadCleanup.ts`)

Images are deleted once nothing uses them:

- **On replace or clear.** When a form replaces or clears a profile photo, organisation or page logo, event or group cover, or a speaker, sponsor or crew photo (or deletes the speaker or sponsor), `releaseUploads(previous, next)` runs after the save commits and deletes the old file. It never throws, and a failure leaves the file for the sweep.
- **Hourly sweep.** The retention pass calls `sweepOrphanUploads`, at most once an hour per process, which walks the `Asset` table 200 rows at a time and deletes uploads more than a day old that nothing references: images uploaded but never saved, and those of deleted speakers, crew members, events or accounts.
- **Speaker portal files.** A speaker's pending photo (`EventSpeakerRevision.photoUrl`) and slides (`EventResource.assetKey`) are listed in `lib/uploadCleanup.ts`, so they are kept while referenced. Slides and their upload parts live under `organisations/<id>/speaker-slides/` as private keys (`isPrivateSpeakerSlidesKey` in `lib/storage/index.ts`) that `/api/uploads` never serves; they are downloaded only through the slides routes, as sandboxed PDF attachments. Parts of an upload that never finished are swept a day later. See [Speaker portal](/features/speaker-portal#slides-downloads).
- **Deleted organisations.** `purgeOrganisationUploads` deletes every S3 object under `organisations/<id>/` after the organisation is deleted (its `Asset` rows cascade).

A key is deleted only when no column refers to it (`referencedUploadKeys`), because one image can be used by several records: a cloned event keeps the original's cover, speakers and logos, and every issued certificate keeps the artwork it was issued with. The check covers every image column (`IMAGE_COLUMNS`, including certificate designs and the snapshots on responses) and matches by containment, so a URL saved under an older public address still counts as a use. `deleteFile` removes both the S3 object and the `Asset` row. Old image URLs stop working once deleted. The storage credentials therefore need `s3:DeleteObject` (and `s3:ListBucket` for organisation purges); a failure is logged and retried by the next sweep.

### Configuration

| Variable | Notes |
| --- | --- |
| `S3_BUCKET`, `S3_REGION` | Required in production |
| `S3_ENDPOINT` | Custom endpoint (R2, MinIO…). Must be `https:` in production |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Set both, or neither to use an IAM role or workload identity. They need put, get, delete and list permission |
| `S3_FORCE_PATH_STYLE=1` | For providers that need path-style addressing |

`npm run production:check` enforces the same rules. To move development or legacy database blobs to S3, run `npm run storage:migrate`. It copies `provider: "database"` rows 25 at a time, then sets `provider: "s3"` and clears `fileData`.

## Invariants

- **Only derivatives are stored.** Never write an uploaded file's original bytes. Always go through `createSafeWebpDerivative`.
- **Heavy image work takes a slot.** Encodes and renders go through `withHeavyImageSlot` so they cannot starve the shared thread pool.
- **Keys are allow-listed and owner-bound.** `uploadFile` refuses any key outside the patterns, or one whose id does not match the caller-supplied owner. New categories must be added to `ORGANISATION_DERIVATIVE_KEY` deliberately.
- **Image URL fields hold plain upload paths only.** Validate with the `lib/uploadUrl.ts` helpers on save, and render stored values only when `hasPlainUploadPath` accepts them.
- **Every image column is listed in `IMAGE_COLUMNS`**, or the sweep will delete images that are still in use.
- **The bucket stays private.** Objects are served only by `/api/uploads`, which re-checks the key pattern and the `Asset` content type. Do not hand out presigned or direct bucket URLs.
- **Validate before decoding.** Header dimensions are checked before sharp touches the bytes, and sharp has a hard `limitInputPixels`, to defend against decompression bombs.
- **Content is always `image/webp` with `nosniff`**, so a crafted upload cannot be served as HTML or script.
- **Every upload is rate limited (`upload`) and permission checked** in its Server Action, before any decoding work.

## Making changes

To add an image upload for a new kind of resource:

1. Pick a category name and add it to the alternation in `ORGANISATION_DERIVATIVE_KEY` in `lib/storage/index.ts`. User-scoped images use `USER_DERIVATIVE_KEY`.
2. In the Server Action: authenticate, check `isActionRateLimited("upload", userId)`, check the permission, enforce the 5 MB cap, call `createSafeWebpDerivative` with sizes that suit the display, build `` `organisations/${orgId}/<category>/${crypto.randomUUID()}.webp` ``, call `uploadFile`, and return `getPublicUrl(key)`. Record an audit event where the resource is organisation-visible, for example `ORGANISATION_LOGO_UPLOADED`.
3. Where the URL is saved on a record, validate it with `isOrganisationUploadUrl(value, orgId, "<category>")`, call `releaseUploads([previous], [next])` after the save, and add the column to `IMAGE_COLUMNS` in `lib/uploadCleanup.ts` and `COLUMNS` in `scripts/clear-invalid-upload-urls.mjs`.
4. Add cases to `tests/unit/storage-key.test.ts`, `tests/unit/upload-url.test.ts` and, if delivery changes, `tests/unit/upload-route.test.ts`.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/image-validation.test.ts`, `image-work.test.ts` | Signatures, header dimensions, pixel limit, single frame, slots |
| `tests/unit/storage-key.test.ts` | Key patterns, traversal and non-WebP rejection |
| `tests/unit/upload-url.test.ts` | Plain upload paths |
| `tests/unit/upload-route.test.ts` | Delivery headers and `404`s |
| `tests/unit/upload-cleanup.test.ts`, `tests/integration/upload-cleanup.db.test.ts` | Release on replace, the sweep, shared images kept |
| `tests/integration/clear-invalid-upload-urls.db.test.ts` | The clean-up script |

```bash
npx vitest run tests/unit/image-validation.test.ts tests/unit/storage-key.test.ts tests/unit/upload-url.test.ts tests/unit/upload-route.test.ts
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration -- tests/integration/upload-cleanup.db.test.ts
```

## Further reading

- [docs/SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md) ("Uploads")
- [docs/CONFIGURATION.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/CONFIGURATION.md)
- [docs/PRODUCTION_RELEASE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PRODUCTION_RELEASE.md) for running the clean-up script under Docker or Helm
- [Configuration reference](/reference/configuration)
- [Deployment](/reference/deployment)
- [Feedback, certificates and reports](/features/feedback-certificates-reports)
