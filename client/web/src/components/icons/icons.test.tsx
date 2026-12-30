import { render, screen } from "@testing-library/react"
import { createRef } from "react"
import { describe, expect, it } from "vitest"

import * as icons from "./index"

describe("Web 图标", () => {
  it("每个图标都包含有效的图形，默认用作装饰", () => {
    const entries = Object.entries(icons)
    const { container } = render(
      <>
        {entries.map(([name, Icon]) => (
          <Icon key={name} />
        ))}
      </>
    )
    const elements = container.querySelectorAll("svg")
    expect(elements).toHaveLength(entries.length)
    elements.forEach((svg, i) => {
      expect(svg, entries[i][0]).toHaveAttribute("viewBox", "0 0 24 24")
      expect(svg).toHaveAttribute("aria-hidden", "true")
      expect(svg).toHaveAttribute("stroke-width", "2")
      expect(svg.childElementCount, entries[i][0]).toBeGreaterThan(0)
    })
  })

  it("保留状态名称、尺寸、描边、动画类和引用", () => {
    const ref = createRef<SVGSVGElement>()
    render(
      <icons.LoaderCircle
        ref={ref}
        aria-label="消息发送中"
        className="animate-spin"
        role="status"
        size={16}
        strokeWidth={1.5}
      />
    )
    const spinner = screen.getByRole("status", { name: "消息发送中" })
    expect(spinner).toBe(ref.current)
    expect(spinner).toHaveClass("animate-spin")
    expect(spinner).toHaveAttribute("width", "16")
    expect(spinner.querySelector("path")).toHaveAttribute("stroke-width", "1.5")
  })
})
