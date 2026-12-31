export function isTypedArray(
  value: unknown,
): value is ArrayBufferView & ArrayLike<number | bigint> {
  return ArrayBuffer.isView(value) && "length" in value;
}

// Normalize the original data first. JSON.stringify calls toJSON before a
// replacer can validate the value or read the elements of a typed array.
function resultValue(value: unknown, key: string | number = "result"): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "-0";
    return Number.isFinite(value) ? value : String(value);
  }
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value;
  if (isTypedArray(value) || Array.isArray(value))
    return Array.from(value, resultValue);
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      return Object.fromEntries(
        Object.entries(value).map(([name, entry]) => [
          name,
          resultValue(entry, name),
        ]),
      );
    }
  }
  throw new TypeError(`Unsupported JSON value at ${key}`);
}

export function resultJsonBlob(payload: unknown): Blob {
  return new Blob([JSON.stringify(resultValue(payload))], {
    type: "application/json",
  });
}
