// RTC media and test counters live in the opener; controls live in its popup.
export function rtcWindowCommand(raw) {
  return (...args) => {
    const [command, ...rest] = args
    if (
      !["find", "wait", "click", "select", "eval", "snapshot"].includes(command)
    )
      return raw(...args)
    const tabs = JSON.parse(raw("tab", "--json")).data.tabs
    const main = tabs.find((tab) => tab.url.includes("/tests/browser/rtc"))
    const popup = tabs.find(
      (tab) =>
        tab.url === "about:blank" &&
        /^(视频会议|语音会议|语音通话|音视频会议)$/.test(tab.title)
    )
    const value = rest.join(" ")
    const opener =
      /私聊|群聊|加入视频会议|加入语音会议|来电设置/.test(value) ||
      /rtcSnapshot|rtcMutation|magicchat-rtc-sync|querySelectorAll\('audio'\)/.test(
        value
      ) ||
      (command === "eval" &&
        !/document.body.innerText|querySelectorAll\('video'\)/.test(value))
    const target = opener ? main : (popup ?? main)
    if (target && !target.active) raw("tab", target.tabId)
    return raw(...args)
  }
}
