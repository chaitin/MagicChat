import { createContext, useContext } from "react"

export const MessageRendering = createContext({ compactText: false, transientThumbnails: false })
export const useMessageRendering = () => useContext(MessageRendering)
