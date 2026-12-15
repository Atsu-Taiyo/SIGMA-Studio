"use client";

import { createContext, useContext, useState } from "react";

import type { Graph3DPictureRequests } from "./graph3d-picture";

/** Provided by a host that outlives its canvas and answers the requests left there (`Graph3DPictureFinisher`). */
export const Graph3DPictureRequestsContext = createContext<Graph3DPictureRequests | null>(null);

export function useGraph3DPictureRequests(): Graph3DPictureRequests {
  const [own] = useState<Graph3DPictureRequests>(() => new Map());
  return useContext(Graph3DPictureRequestsContext) ?? own;
}
