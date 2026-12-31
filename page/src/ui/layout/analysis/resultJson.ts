export function isTypedArray(
  value: unknown,
): value is ArrayBufferView & ArrayLike<number | bigint> {
  return ArrayBuffer.isView(value) && "length" in value;
}

// JSON.stringify visits every element of a replacement array, including
// bigint columns. Ordinary arrays and records keep their original structure.
function resultValue(key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "-0";
    return Number.isFinite(value) ? value : String(value);
  }
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value;
  if (isTypedArray(value)) return Array.from(value);
  if (Array.isArray(value)) return value;
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) return value;
  }
  throw new TypeError(`Unsupported JSON value at ${key || "result"}`);
}

export function resultJsonBlob(payload: unknown): Blob {
  return new Blob([JSON.stringify(payload, resultValue)], {
    type: "application/json",
  });
}
