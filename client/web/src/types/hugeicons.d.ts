// 4.3.2 只在主入口提供类型；独立 ESM 文件导出的数据与官方渲染器一致。
declare module "@hugeicons/core-free-icons/dist/esm/*" {
  const icon: import("@hugeicons/react").IconSvgElement
  export default icon
}
