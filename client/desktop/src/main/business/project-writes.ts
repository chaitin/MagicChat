import { ACCOUNT_DATA_CHANNELS as data } from "../../shared/account-data.ts"
import { OFFICE } from "../../shared/sdk-office.ts"

// 交给主进程统一等待写入回执，项目窗口和主窗不能各自排空。
export const projectWrites = [
  OFFICE.bind,
  data.createProject,
  data.updateProjectTask,
  data.createProjectTask,
  data.deleteProjectTask,
  data.addProjectTaskComment,
  data.uploadProjectTaskImage,
]
