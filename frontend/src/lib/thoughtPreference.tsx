import { useSyncExternalStore } from "react";

export type ThoughtPreference = "auto" | "collapsed" | "hidden";
const KEY = "unity.thought-view";
const CHANGE = "unity-thought-view-change";
let fallback: ThoughtPreference = "auto";
function read(): ThoughtPreference {
  try {
    const value = localStorage.getItem(KEY);
    return value === "collapsed" || value === "hidden" || value === "auto" ? value : fallback;
  } catch { return fallback; }
}
function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(CHANGE, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(CHANGE, notify);
  };
}
export function useThoughtPreference() {
  return useSyncExternalStore(subscribe, read, () => "auto" as const);
}
export function ThoughtPreferenceControl() {
  const preference = useThoughtPreference();
  return <label className="thought-preference">思考流显示
    <select aria-label="思考流显示" value={preference} onChange={(event) => {
      fallback = event.target.value as ThoughtPreference;
      try { localStorage.setItem(KEY, fallback); } catch { /* Still usable without storage. */ }
      window.dispatchEvent(new Event(CHANGE));
    }}>
      <option value="auto">自动微窗</option>
      <option value="collapsed">仅折叠条</option>
      <option value="hidden">隐藏</option>
    </select>
    <small>立即生效，仅保存在此浏览器。</small>
  </label>;
}
