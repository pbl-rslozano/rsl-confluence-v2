/**
 * scenario-view.ts — v2.11 (WP46) the Scenarios view state shared by the detail sheet's Scenarios panel and the
 * full-screen chart's scenarios bar: one asset key, one horizon (6 or 24 bars) and whether the projection is shown.
 *
 * "Show on chart" turns the projection on and, in the same click, asks the price chart for full screen (the browser's
 * Fullscreen API needs that click; showOnChart never awaits before asking). A different coin or timeframe takes the
 * projection off and keeps the chosen horizon. Display only: nothing here reaches scoring.
 */
import type { ScHorizon } from "./scenarios";

export interface ScenarioView {
  assetKey: string;
  horizon: ScHorizon;
  show: boolean;
}

export type ScenarioAction =
  | { type: "show" }
  | { type: "hide" }
  | { type: "horizon"; h: ScHorizon }
  | { type: "asset"; key: string };

export function initialScenarioView(assetKey: string): ScenarioView {
  return { assetKey, horizon: 6, show: false };
}

/** Pure reducer; returns the same object when nothing changes (so React skips the re-render). */
export function scenarioViewReducer(state: ScenarioView, action: ScenarioAction): ScenarioView {
  switch (action?.type) {
    case "show":
      return state.show ? state : { ...state, show: true };
    case "hide":
      return state.show ? { ...state, show: false } : state;
    case "horizon":
      if ((action.h !== 6 && action.h !== 24) || action.h === state.horizon) return state;
      return { ...state, horizon: action.h };
    case "asset":
      return action.key === state.assetKey ? state : { ...state, assetKey: action.key, show: false };
    default:
      return state;
  }
}

/**
 * The "Show on chart" click: dispatch "show", then call the chart's enter-full-screen action synchronously (still inside
 * the user's click), never awaiting first. With no chart mounted (chart replay open) only the projection turns on; a chart
 * that throws does not undo it (its own fallback is the Focus view).
 */
export function showOnChart(dispatch: (a: ScenarioAction) => void, enterFull: (() => unknown) | null | undefined): void {
  dispatch({ type: "show" });
  if (!enterFull) return;
  try {
    enterFull();
  } catch {
    /* the projection stays on in the sheet */
  }
}
