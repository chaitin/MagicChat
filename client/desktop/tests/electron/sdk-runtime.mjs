import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { mkdtemp, cp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
const require = createRequire(import.meta.url)
const asar = createRequire(require.resolve("electron-builder"))("@electron/asar")
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const directory = await mkdtemp(path.join(tmpdir(), "magicchat-sdk-electron-"))
const source = path.join(directory, "app")
try {
  await cp(path.join(root, "../integrations/dist"), path.join(source, "integrations"), { recursive: true })
  await writeFile(
    path.join(source, "package.json"),
    JSON.stringify({
      name: "sdk-runtime-test",
      version: "1.0.0",
      type: "module",
      main: "main.mjs",
    }),
  )
  await writeFile(
    path.join(source, "main.mjs"),
    `
import {app} from 'electron'
import {createIntegrations} from './integrations/typescript/integrations.js'
import {desktopIntegrationHost} from './integrations/hosts/integration-desktop.js'
app.whenReady().then(async()=>{
try {
 const client=await createIntegrations({serverId:'test',serverUrl:'https://chat.test',userId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',host:desktopIntegrationHost(async()=>({url:'https://docs.test/studio/',origins:['https://docs.test'],identity_origin:'https://chat.test',integrations:['doc']}))})
 const value=await client.documents.open({integrationId:'doc',resourceId:'resource-1'})
 if(value.url!=='https://docs.test/studio/docs/resource-1')throw new Error('invalid core response')
 await client.close()
 console.log('SDK_RUNTIME_OK')
 app.exit(0)
}catch(error){console.error(error);app.exit(1)}
})
`,
  )
  const archive = path.join(directory, "app.asar")
  await asar.createPackage(source, archive)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(require("electron"), [archive], { env, stdio: ["ignore", "pipe", "pipe"] })
  let output = ""
  child.stdout.on("data", (value) => {
    output += value
  })
  child.stderr.on("data", (value) => {
    output += value
  })
  const timer = setTimeout(() => child.kill("SIGKILL"), 30000)
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject)
    child.once("exit", resolve)
  })
  clearTimeout(timer)
  assert.equal(code, 0, output)
  assert.match(output, /SDK_RUNTIME_OK/)
  process.stdout.write("Electron ASAR: Worker and shared WASM runtime passed\n")
} finally {
  await rm(directory, { recursive: true, force: true })
}
