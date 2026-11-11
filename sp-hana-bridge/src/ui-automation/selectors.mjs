export const SELECTORS = Object.freeze({
  appRoot: { selector: "app-root", fallbacks: [], required: true, testedVersions: ["19.3.1"], group: "core" },
  focusOverlay: { selector: "focus-mode-overlay", fallbacks: [], required: false, testedVersions: ["19.3.1"], group: "focus" },
  addTaskBar: { selector: "add-task-bar", fallbacks: [], required: false, testedVersions: ["19.3.1"], group: "layout" },
  notesPanel: { selector: "task-detail-panel", fallbacks: ["mat-sidenav"], required: false, testedVersions: ["19.3.1"], group: "layout" },
  // SP 19.3.1 的组件选择器，逐个对 resources/app.asar 里的 @Component({selector}) 核对过：
  // 习惯页根组件是 habit-page（habit-tracker 只是它内部的行），看板根组件是 boards（board-panel 是面板）。
  habitsPage: { selector: "habit-page", fallbacks: ["habit-tracker"], required: false, testedVersions: ["19.3.1"], group: "habits" },
  boardsPage: { selector: "boards", fallbacks: ["board-panel"], required: false, testedVersions: ["19.3.1"], group: "boards" },
});

export const SELECTOR_GROUPS = Object.freeze({
  core: ["appRoot"],
  focus: ["focusOverlay"],
  layout: ["addTaskBar", "notesPanel"],
  habits: ["habitsPage"],
  boards: ["boardsPage"],
});
