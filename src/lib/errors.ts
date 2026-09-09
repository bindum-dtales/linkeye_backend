/**
 * The one error type the app throws deliberately. Anything else reaching the
 * error middleware is a bug and is reported as INTERNAL_ERROR without detail.
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }

  static badRequest(code: string, message: string) { return new ApiError(400, code, message) }
  static unauthorized(message = 'Authentication required') { return new ApiError(401, 'UNAUTHORIZED', message) }
  static forbidden(message = 'Insufficient permissions') { return new ApiError(403, 'FORBIDDEN', message) }
  static notFound(code: string, message: string) { return new ApiError(404, code, message) }
  static conflict(code: string, message: string) { return new ApiError(409, code, message) }
}
