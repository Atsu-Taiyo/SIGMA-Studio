import * as React from "react";
export function require(id) {
  if (id === "react") return React;
  throw new Error("Unsupported module " + id);
}
