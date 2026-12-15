type Fields = Record<string, unknown>;

// Workers Logs はオブジェクトをそのまま渡すとフィールドとして索引する
function write(level: "info" | "warn" | "error", message: string, fields: Fields): void {
  const entry = { level, message, ...fields };
  if (level === "error") console.error(entry);
  else if (level === "warn") console.warn(entry);
  else console.log(entry);
}

function describeError(error: unknown): string {
  return error instanceof Error
    ? (error.stack ?? `${error.name}: ${error.message}`)
    : String(error);
}

export const log = {
  info: (message: string, fields: Fields = {}) => write("info", message, fields),
  warn: (message: string, fields: Fields = {}) => write("warn", message, fields),
  error: (message: string, error: unknown, fields: Fields = {}) =>
    write("error", message, { ...fields, error: describeError(error) }),
};
