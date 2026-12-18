// Mirrors ../src/types.ts: the GUI folder is loaded on its own, so it cannot import from the server part.
export type Platform = "ios" | "android"

export interface Device {
  /** Simulator UDID, or the adb serial of a running emulator (its AVD name while stopped). */
  id: string
  name: string
  /** e.g. `iOS 27.0`. */
  version: string
  platform: Platform
  booted: boolean
  /** Why the device cannot start, e.g. its iOS runtime is missing. */
  unavailable: string | null
  /** Stays the same while the device starts and stops: `ios:<udid>` or `android:<avd name>`. */
  key: string
}

export interface DeviceList {
  devices: Device[]
  errors: string[]
  platforms: Platform[]
}

export interface HubStatus {
  state: "stopped" | "starting" | "running" | "failed"
  origin: string | null
  error: string | null
  platforms: Platform[]
}
