/** One diagram. Local keys (not document ids) survive clipboard copies and shared projection.
 * Coordinates in unscaled CSS pixels. Resize only changes the enclosing overlay's w and h. */
export interface ApparatusSpec {
  version: 1;
  width: number;
  height: number;
  parts: ApparatusPart[];
  connections: ApparatusConnection[];
}

export type ApparatusKind =
  | "beaker" | "erlenmeyer" | "testTube" | "cylinder" | "burette" | "pipette" | "volumetricFlask"
  | "stand" | "cell" | "electrode" | "source" | "meter" | "burner" | "roundFlask" | "sideFlask"
  | "thermometer" | "condenser" | "stopper" | "washBottle" | "gasJar" | "trough" | "saltBridge" | "uTube";

export interface ApparatusPoint { x: number; y: number }

export interface ApparatusPart extends ApparatusPoint {
  key: string;
  kind: ApparatusKind;
  /** x,y locate the top left before clockwise rotation about the centre, in degrees. */
  width: number;
  height: number;
  angle?: number;
  label?: string;
  /** Offset from the centre of the part. By default labels sit underneath. */
  labelOffset?: ApparatusPoint;
  /** Percent from the bottom. A divided cell and a U-tube can have a different right level. */
  level?: number;
  rightLevel?: number;
  pattern?: "hatch" | "dots" | "plain";
  color?: string;
  rightColor?: string;
  /** All positions expressed in percent unless indicated otherwise. */
  conical?: boolean;
  spout?: boolean;
  ticks?: number;
  capacity?: number;
  marked?: boolean;
  neck?: number;
  capped?: boolean;
  sediment?: boolean;
  meniscus?: boolean;
  open?: boolean;
  drop?: boolean;
  clamp?: number;
  reverse?: boolean;
  divider?: boolean;
  material?: string;
  bubbles?: number;
  deposit?: boolean;
  voltmeter?: boolean;
  reading?: string;
  flame?: number;
  chips?: number;
  temperature?: number;
  holes?: number;
  depth?: number;
}

export interface ApparatusEndpoint {
  /** A point in the part's local unit square, transformed with that part. */
  part: string;
  u: number;
  v: number;
}

export interface ApparatusConnection {
  key: string;
  kind: "wire" | "tube" | "clamp";
  from: ApparatusEndpoint;
  to: ApparatusEndpoint;
  /** Absolute waypoints. Without these a wire follows a right-angled route. */
  via?: ApparatusPoint[];
  label?: string;
}
