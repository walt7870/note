// 统一错误类型：路由层捕获后输出 {error: {code, message}}。

export class ApiError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown> | undefined;
  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = (message: string, code = 'bad_request') => new ApiError(400, code, message);
export const notFound = (message = '资源不存在') => new ApiError(404, 'not_found', message);
export const conflict = (message: string, extra?: Record<string, unknown>, code = 'conflict') =>
  new ApiError(409, code, message, extra);
