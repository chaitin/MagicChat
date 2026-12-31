import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { MemoryRouter } from "react-router"
import { AppInfoContext } from "@/lib/app-info-context"
import { defaultAppInfo } from "@/lib/app-info"
import { ProjectNavigation } from "./projects/project-navigation"
import { DocumentModuleGate } from "./document-module-gate"
afterEach(cleanup)
it.each([true, false])(
  "document entry and page follow capability %s",
  (enabled) => {
    render(
      <AppInfoContext.Provider
        value={{
          ...defaultAppInfo,
          documentsEnabled: enabled,
          setAuthenticated: () => {},
        }}
      >
        <MemoryRouter>
          <ProjectNavigation />
          <DocumentModuleGate>
            <div>文档内容</div>
          </DocumentModuleGate>
        </MemoryRouter>
      </AppInfoContext.Provider>
    )
    expect(screen.queryByRole("link", { name: "文档" }) !== null).toBe(false)
    expect(screen.queryByText("文档内容") !== null).toBe(enabled)
  }
)
