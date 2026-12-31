import { Outlet } from "react-router"
import { AppLayout } from "@/components/app-layout"
export function AuthenticatedWorkspace() {
  return <Outlet />
}
export function ClientNavigationLayout() {
  return <AppLayout />
}
