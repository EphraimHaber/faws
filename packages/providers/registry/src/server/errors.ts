import { DomainError } from "@faws/kit";

export class RegistryConnectionNotFoundError extends DomainError {
  readonly kind = "RegistryConnectionNotFoundError";
  readonly status = "NOT_FOUND";

  constructor() {
    super("That registry is no longer saved.");
    this.name = "RegistryConnectionNotFoundError";
  }
}

/** The dropped file is not an image faws can push, or is no longer here. */
export class ImageArchiveError extends DomainError {
  readonly kind = "ImageArchiveError";
  readonly status = "BAD_REQUEST";

  constructor(message: string) {
    super(message);
    this.name = "ImageArchiveError";
  }
}

/** The registry could not be reached, or refused something other than the sign in. */
export class RegistryRequestError extends DomainError {
  readonly kind = "RegistryRequestError";
  readonly status = "PRECONDITION_FAILED";
  /** The HTTP status, or null when there was no answer at all. */
  readonly httpStatus: number | null;

  constructor(message: string, httpStatus: number | null) {
    super(message);
    this.name = "RegistryRequestError";
    this.httpStatus = httpStatus;
  }

  protected override details() {
    return { httpStatus: this.httpStatus };
  }
}

/** The registry did not accept the sign in, or it may not push where it was asked to. */
export class RegistryAuthError extends DomainError {
  readonly kind = "RegistryAuthError";
  readonly status = "PRECONDITION_FAILED";

  /** The sign in itself failed, so everything else sent with it would too. */
  readonly wholeAccount: boolean;

  constructor(message: string, wholeAccount = false) {
    super(message);
    this.name = "RegistryAuthError";
    this.wholeAccount = wholeAccount;
  }
}

/** The tag names another image, and the push was not told to move it. */
export class TagExistsError extends DomainError {
  readonly kind = "TagExistsError";
  readonly status = "CONFLICT";
  readonly target: string;

  constructor(target: string) {
    super(`${target} already exists. Pushing would move the tag to this image.`);
    this.name = "TagExistsError";
    this.target = target;
  }

  protected override details() {
    return { target: this.target };
  }
}

export class PackageRegistryNotFoundError extends DomainError {
  readonly kind = "PackageRegistryNotFoundError";
  readonly status = "NOT_FOUND";

  constructor() {
    super("That package registry is no longer saved.");
    this.name = "PackageRegistryNotFoundError";
  }
}

/** The dropped file holds no package faws can publish, or is no longer here. */
export class PackageFileError extends DomainError {
  readonly kind = "PackageFileError";
  readonly status = "BAD_REQUEST";

  constructor(message: string) {
    super(message);
    this.name = "PackageFileError";
  }
}

/** Whether a refusal came from the registry itself rather than from not reaching it. */
export function isRefusal(err: unknown): boolean {
  if (err instanceof RegistryAuthError) return true;
  return (
    err instanceof RegistryRequestError &&
    err.httpStatus !== null &&
    err.httpStatus >= 400 &&
    err.httpStatus < 500 &&
    err.httpStatus !== 429
  );
}
