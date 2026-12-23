/**
 * Where a device keeps the handwriting of one shared material which the server has not taken yet (`InkOutbox`): texts by
 * name. The desktop app keeps them as files of a folder, the iPad through its native side.
 */
export interface InkStore {
  names(): Promise<string[]>;
  /** Undefined when there is none. */
  read(name: string): Promise<string | undefined>;
  /** Replaces the text whole. It resolves once the text outlives the app: a crash leaves the old one or the new one. */
  write(name: string, text: string): Promise<void>;
  remove(name: string): Promise<void>;
}
