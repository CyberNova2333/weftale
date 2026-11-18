// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置主页 core:home（设计文稿附录 D Q74、Q84；Phase 3 设计稿「主页与章节列表及入口形态」，2026-10-18 放行）。
// 由 Platform 以内置条目登记，画法在外壳：章节列表（只用 script:flow.chapters() 的实际数据）、存读档与设置入口；
// 不预置编队、战斗等玩法入口（Q84）。不可用章节只显示中性的「尚未开放」，不从条件推出解锁说明。
import { animate, createScope, stagger, utils } from "animejs";
import type { ScreenEntry } from "../core/platform/index";
import type { FlowService } from "../core/scriptplay/index";
import type { TextViewService } from "../core/text/index";
import { h, replace } from "../shared/dom";

export interface HomeDeps {
  flow(): FlowService | undefined;
  text(): TextViewService | undefined;
  /** 提供各章节的包名（经控制面的 registrySources，单元看不到）。 */
  chapterSources(ids: readonly string[]): string[];
  /** 章节、语言或单元变化时通知重画；返回退订。 */
  subscribe(listener: () => void): () => void;
  openSaves(): void;
  openImport(): void;
  openTrust(): void;
  /** 打不开目标界面等出错时交外壳提示。 */
  report(error: unknown): void;
}

export function homeScreen(deps: HomeDeps): ScreenEntry {
  return {
    screen: "core:home",
    render(container, { navigate }) {
      const go = (name: string, params?: Record<string, unknown>) => {
        try {
          navigate(name, params);
        } catch (error) {
          deps.report(error);
        }
      };
      const root = h("div", {
        class: "home-screen",
        "data-skin": "home.frame",
      });
      (container as HTMLElement).append(root);
      let motion: ReturnType<typeof createScope> | undefined;
      const draw = () => {
        motion?.revert();
        const chapters = deps.flow()?.chapters() ?? [];
        const sources = deps.chapterSources(chapters.map((c) => c.id));
        replace(
          root,
          chapters.length ? chapterList(chapters, sources) : emptyState(),
          h(
            "aside",
            { class: "home-side", "aria-label": "快捷入口" },
            sideCard(
              "save",
              "存读档",
              "基于外壳本地存储，查看与管理各进度槽位，读取历史剧本进度。",
              "打开存读档面板",
              deps.openSaves,
            ),
            sideCard(
              "settings",
              "设置",
              "独立设置界面，调节音频通道、文字排印速率、画面缩放与皮肤切换。",
              "进入独立设置界面",
              () => go("core:settings"),
            ),
          ),
        );
      };
      const chapterList = (
        chapters: ReturnType<FlowService["chapters"]>,
        sources: string[],
      ) =>
        h(
          "section",
          { class: "home-main", "aria-label": "章节选择" },
          h(
            "h1",
            { class: "home-title", "data-skin": "home.title" },
            "剧本章节目录",
            sources.length > 0 &&
              h(
                "span",
                { class: "home-source" },
                `（当前数据包：${sources.join("、")}）`,
              ),
          ),
          h(
            "p",
            { class: "home-subtitle", "data-skin": "home.subtitle" },
            `从当前已装载的剧本单元中检索到 ${chapters.length} 个章节`,
          ),
          h(
            "div",
            { class: "home-chapters", role: "list" },
            ...chapters.map(({ id, chapter, available }, index) => {
              const title = h("span", {}, id);
              void deps
                .text()
                ?.render(chapter.title, title)
                .catch(() => {
                  title.textContent = id;
                });
              return h(
                "article",
                {
                  class: `home-chapter${available ? "" : " locked"}`,
                  role: "listitem",
                  "data-skin": "home.chapter",
                  "aria-disabled": available ? undefined : "true",
                },
                h(
                  "div",
                  { class: "home-chapter-info" },
                  h(
                    "span",
                    {
                      class: `home-badge${available ? " open" : ""}`,
                      "data-skin": "home.chapter.badge",
                    },
                    available ? "已开放" : "尚未开放",
                  ),
                  h(
                    "h2",
                    { class: "home-chapter-title" },
                    `第 ${String(index + 1).padStart(2, "0")} 章 · `,
                    title,
                  ),
                ),
                h(
                  "button",
                  {
                    class: "home-btn",
                    type: "button",
                    "data-skin": "home.button.enter",
                    disabled: !available,
                    onclick: () => go("core:story", { chapter: id }),
                  },
                  available ? "进入本章" : "尚未开放",
                ),
              );
            }),
          ),
        );
      const emptyState = () =>
        h(
          "section",
          { class: "home-main home-empty", "data-skin": "home.empty" },
          h("div", { class: "home-empty-icon", "aria-hidden": "true" }, "📭"),
          h(
            "h2",
            { class: "home-empty-title", "data-skin": "home.empty.title" },
            "当前未检测到已登记的剧本章节",
          ),
          h(
            "p",
            { class: "home-empty-desc", "data-skin": "home.empty.desc" },
            "尚未装载剧本章节包，或已装载的数据包中没有章节定义。",
          ),
          h(
            "div",
            { class: "home-empty-actions" },
            h(
              "button",
              {
                class: "home-btn",
                type: "button",
                "data-skin": "home.button.import",
                onclick: deps.openImport,
              },
              "打开离线导入面板",
            ),
            h(
              "button",
              {
                class: "btn",
                type: "button",
                "data-skin": "home.button.trust",
                onclick: deps.openTrust,
              },
              "查看扩展单元信任状态",
            ),
          ),
        );
      const sideCard = (
        key: "save" | "settings",
        title: string,
        desc: string,
        action: string,
        onclick: () => void,
      ) =>
        h(
          "div",
          { class: "home-card", "data-skin": `shell.card.${key}` },
          h(
            "h3",
            {
              class: "home-card-title",
              "data-skin": `shell.card.title.${key}`,
            },
            title,
          ),
          h(
            "p",
            { class: "home-card-desc", "data-skin": `shell.card.desc.${key}` },
            desc,
          ),
          h(
            "button",
            {
              class: "home-card-btn",
              type: "button",
              "data-skin": `home.button.${key}`,
              onclick,
            },
            h("span", {}, action),
            h("span", { "aria-hidden": "true" }, "➔"),
          ),
        );
      const originalDraw = draw;
      const reveal = () => {
        root.classList.add("home-entering");
        originalDraw();
        motion = createScope({
          root,
          mediaQueries: { reduced: "(prefers-reduced-motion: reduce)" },
        }).add((self) => {
          if (!self || self.matches["reduced"]) {
            root.classList.remove("home-entering");
            return;
          }
          const panels = root.querySelectorAll(".home-main, .home-card");
          if (panels.length) {
            for (const panel of panels) {
              const el = panel as HTMLElement;
              el.style.opacity = "0";
              el.style.transform = "translateY(14px)";
            }
            const entrance = animate(panels, {
              opacity: [0, 1],
              y: [14, 0],
              duration: 1100,
              delay: stagger(110),
              ease: "out(2)",
              onComplete: () => {
                root.classList.remove("home-entering");
                utils.cleanInlineStyles(entrance);
              },
            });
          } else {
            root.classList.remove("home-entering");
          }
        });
      };
      reveal();
      // 外部数据订阅更新时仅重绘内容，不再重复重放浮现入场动效，杜绝交互抽搐
      const unsubscribe = deps.subscribe(draw);
      return () => {
        motion?.revert();
        unsubscribe();
        root.remove();
      };
    },
  };
}
