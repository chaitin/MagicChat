// Hugeicons 4.3.2 为入口提供类型，但没有为按需引入的 JS 文件提供独立声明。
declare module "@hugeicons/core-free-icons/dist/esm/*" {
  const icon: import("@/components/icons/app-icon").IconData
  export default icon
}
