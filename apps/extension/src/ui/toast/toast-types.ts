export type ToastKind = 'success' | 'warning' | 'error'

export interface ToastNotice {
  onRead?: () => void
  id: number
  message: string
  kind: ToastKind
}
