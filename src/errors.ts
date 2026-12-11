/** API・MCP 共通のエラー。code は仕様書に出てくる機械向けの名前 */
export class OtooriError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) } };
  }
}

export const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  new OtooriError(code, message, 400, details);
