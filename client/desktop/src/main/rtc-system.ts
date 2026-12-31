import type {
  DesktopRTCAction,
  DesktopRTCIncoming,
  DesktopRTCSystemState,
} from "../shared/rtc-system"

type Ports = {
  isActiveTarget(id: string): boolean
  createWindow(
    incoming: DesktopRTCIncoming,
    action: (action: DesktopRTCAction["action"]) => void,
    closed: () => void,
  ): { close(): void }
  preventSleep(): number
  allowSleep(id: number): void
  backgroundThrottling(value: boolean): void
  action(value: DesktopRTCAction): void
  now?: () => number
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

/** Owns only native presentation and a bounded power lease; no media credentials. */
export class DesktopRTCSystem {
  private state: DesktopRTCSystemState | null = null
  private window: ReturnType<Ports["createWindow"]> | null = null
  private invitation: string | null = null
  private dismissed = new Set<string>()
  private blocker: number | null = null
  private lastSeen = 0
  private now: () => number
  private ports: Ports
  constructor(ports: Ports) {
    this.ports = ports
    this.now = ports.now ?? Date.now
  }

  sync(value: DesktopRTCSystemState) {
    if (
      !value ||
      typeof value.targetId !== "string" ||
      !uuid.test(value.controllerId) ||
      typeof value.active !== "boolean" ||
      !this.ports.isActiveTarget(value.targetId)
    )
      throw new Error("通话账号已失效")
    const incoming = value.incoming
    if (
      incoming &&
      (!uuid.test(incoming.sessionId) ||
        !uuid.test(incoming.invitationId) ||
        typeof incoming.name !== "string" ||
        incoming.name.length > 120 ||
        !Number.isFinite(incoming.expiresAt) ||
        incoming.expiresAt > this.now() + 31000)
    )
      throw new Error("来电窗口参数错误")
    if (this.state?.controllerId !== value.controllerId) {
      this.clearAll()
      this.dismissed.clear()
    }
    this.state = { ...value, incoming: incoming ? { ...incoming } : null }
    this.lastSeen = this.now()
    if (value.active && this.blocker === null) {
      this.blocker = this.ports.preventSleep()
      this.ports.backgroundThrottling(false)
    } else if (!value.active) this.releasePower()
    this.present()
  }
  clear(targetId: string, controllerId: string) {
    if (this.state?.targetId === targetId && this.state.controllerId === controllerId)
      this.clearAll()
  }
  tick() {
    if (
      this.state &&
      (!this.ports.isActiveTarget(this.state.targetId) || this.now() - this.lastSeen > 20000)
    )
      this.clearAll()
    else this.present()
  }
  clearAll() {
    this.state = null
    this.closeWindow()
    this.releasePower()
  }
  private releasePower() {
    if (this.blocker !== null) {
      this.ports.allowSleep(this.blocker)
      this.blocker = null
      this.ports.backgroundThrottling(true)
    }
  }
  private closeWindow() {
    const window = this.window
    this.window = null
    this.invitation = null
    window?.close()
  }
  private present() {
    const state = this.state
    const call = state?.incoming
    if (!state || !call || call.expiresAt <= this.now() || this.dismissed.has(call.invitationId)) {
      this.closeWindow()
      return
    }
    if (this.invitation === call.invitationId) return
    this.closeWindow()
    this.invitation = call.invitationId
    const current = this.ports.createWindow(
      call,
      (action) => {
        if (
          this.state?.controllerId !== state.controllerId ||
          this.invitation !== call.invitationId ||
          call.expiresAt <= this.now() ||
          !this.ports.isActiveTarget(state.targetId)
        )
          return
        this.dismissed.add(call.invitationId)
        this.ports.action({
          targetId: state.targetId,
          controllerId: state.controllerId,
          sessionId: call.sessionId,
          invitationId: call.invitationId,
          action,
        })
        this.closeWindow()
      },
      () => {
        if (this.window === current) {
          this.dismissed.add(call.invitationId)
          this.window = null
          this.invitation = null
        }
      },
    )
    this.window = current
  }
}
