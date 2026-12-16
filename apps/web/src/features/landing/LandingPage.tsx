import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type SVGProps } from 'react';
import {
  ArrowRightIcon,
  ArrowTopRightOnSquareIcon,
  LockClosedIcon,
  MoonIcon,
  SunIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Token } from '@astryxdesign/core/Token';
import type { GatewayCapabilities } from '@inkwash/core';
import {
  ACCESS_MODES,
  ARCHITECTURE_MODULES,
  ENGINE_STAGES,
  LANDING_DIFF_EXAMPLES,
  type AccessModeInfo,
  type LandingDiffExample,
} from './showcaseData';
import './LandingPage.css';

type SvgIconComponent = ComponentType<SVGProps<SVGSVGElement>>;

const DEFAULT_GIT_REPO_URL = 'https://github.com/arlo1012/Inkwash';

function resolveGitRepoUrl(): string {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
  const candidate = env?.VITE_GITHUB_URL?.trim();
  if (candidate && /^https?:\/\//i.test(candidate)) {
    return candidate;
  }
  return DEFAULT_GIT_REPO_URL;
}

const GitHubMark: SvgIconComponent = (props) => (
  <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true" {...props}>
    <path
      fill="currentColor"
      d="M12 2C6.48 2 2 6.58 2 12.26c0 4.53 2.87 8.37 6.84 9.73.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.37-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.36 9.36 0 0112 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.6.69.49A10.27 10.27 0 0022 12.26C22 6.58 17.52 2 12 2z"
    />
  </svg>
);

export interface LandingPageProps {
  capabilities: GatewayCapabilities;
  themeMode: 'light' | 'dark' | 'system';
  onChangeThemeMode: (mode: 'light' | 'dark' | 'system') => void;
  onOpenLogin: () => void;
  onOpenRegister: () => void;
  onEnterWorkbench?: () => void;
}

function resolveAllowRegistration(capabilities: GatewayCapabilities): boolean {
  return capabilities.allowRegistration !== false;
}

function formatDropPct(example: LandingDiffExample): string {
  const drop = Math.round(
    ((example.beforeAiScore - example.afterAiScore) / example.beforeAiScore) * 100,
  );
  return `-${drop}%`;
}

function useSystemPrefersDark(): boolean {
  const [prefersDark, setPrefersDark] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    setPrefersDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return prefersDark;
}

export function LandingPage({
  capabilities,
  themeMode,
  onChangeThemeMode,
  onOpenLogin,
  onOpenRegister,
  onEnterWorkbench,
}: LandingPageProps) {
  const [selectedExampleId, setSelectedExampleId] = useState<string>(LANDING_DIFF_EXAMPLES[0].id);
  const [diffViewMode, setDiffViewMode] = useState<'inline' | 'split'>('inline');
  const [selectedAccessId, setSelectedAccessId] = useState<AccessModeInfo['id']>('web');
  const systemPrefersDark = useSystemPrefersDark();
  const tabIdPrefix = useId();
  const genreTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const accessTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const isAuthenticated = Boolean(capabilities.user);
  const allowRegistration = resolveAllowRegistration(capabilities);
  const gitRepoUrl = useMemo(() => resolveGitRepoUrl(), []);
  const activeExample =
    LANDING_DIFF_EXAMPLES.find((item) => item.id === selectedExampleId) ?? LANDING_DIFF_EXAMPLES[0];
  const activeAccess =
    ACCESS_MODES.find((item) => item.id === selectedAccessId) ?? ACCESS_MODES[0]!;

  // Follow modern-web-guidance `dark-mode-toggle`: resolve rendered scheme and revert to `system`
  // when toggling back to match the OS preference instead of silently pinning it.
  const effectiveIsDark = themeMode === 'system' ? systemPrefersDark : themeMode === 'dark';
  const toggleTheme = () => {
    const target: 'light' | 'dark' = effectiveIsDark ? 'light' : 'dark';
    const systemScheme: 'light' | 'dark' = systemPrefersDark ? 'dark' : 'light';
    onChangeThemeMode(target === systemScheme ? 'system' : target);
  };

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) {
      meta.content = themeMode === 'system' ? 'light dark' : themeMode;
    }
  }, [themeMode]);

  const handleTabKeyDown = (
    e: React.KeyboardEvent,
    index: number,
    count: number,
    onSelect: (nextIdx: number) => void,
    refs: React.MutableRefObject<Array<HTMLButtonElement | null>>,
  ) => {
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (index + 1) % count;
    else if (e.key === 'ArrowLeft') nextIdx = (index - 1 + count) % count;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = count - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      onSelect(nextIdx);
      const target = refs.current[nextIdx];
      target?.focus();
      target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  const brandMark = (
    <>
      <img
        src="/favicon.svg"
        alt=""
        aria-hidden="true"
        width={24}
        height={24}
        className="inkwash-landing-brand-logo"
      />
      <span className="inkwash-landing-brand-title">Inkwash</span>
      <span className="inkwash-landing-brand-sub">洗墨</span>
    </>
  );

  return (
    <div className="inkwash-landing-root">
      {/* Sticky Top Header */}
      <header className="inkwash-landing-header">
        <div className="inkwash-landing-header-inner">
          {isAuthenticated && onEnterWorkbench ? (
            <button
              type="button"
              className="inkwash-landing-brand"
              aria-label="返回 Inkwash 工作台"
              onClick={onEnterWorkbench}
            >
              {brandMark}
            </button>
          ) : (
            <a href="#top" className="inkwash-landing-brand" aria-label="Inkwash 洗墨首页">
              {brandMark}
            </a>
          )}

          <nav className="inkwash-landing-nav" aria-label="页面导航">
            <a href="#diff-showcase" className="inkwash-landing-nav-link">
              效果对比
            </a>
            <a href="#engine" className="inkwash-landing-nav-link">
              三阶工作流
            </a>
            <a href="#architecture" className="inkwash-landing-nav-link">
              接入与开源
            </a>
            <a
              href={gitRepoUrl}
              target="_blank"
              rel="noreferrer"
              className="inkwash-landing-nav-link"
            >
              <GitHubMark width={15} height={15} />
              <span>GitHub</span>
            </a>
          </nav>

          <div className="inkwash-landing-header-actions">
            <IconButton
              label={effectiveIsDark ? '切换浅色外观' : '切换深色外观'}
              tooltip={effectiveIsDark ? '切换浅色外观' : '切换深色外观'}
              size="sm"
              variant="ghost"
              icon={<Icon icon={effectiveIsDark ? SunIcon : MoonIcon} size="sm" />}
              onClick={toggleTheme}
            />
            {isAuthenticated && onEnterWorkbench ? (
              <Button label="进入工作台" variant="primary" size="sm" onClick={onEnterWorkbench} />
            ) : (
              <>
                <Button label="登录" variant="secondary" size="sm" onClick={onOpenLogin} />
                {allowRegistration && (
                  <Button label="注册" variant="primary" size="sm" onClick={onOpenRegister} />
                )}
              </>
            )}
          </div>
        </div>
      </header>

      <main id="top">
        {/* Hero Section */}
        <section className="inkwash-landing-hero">
          <div className="inkwash-landing-container">
            <div className="inkwash-landing-hero-inner">
              <div className="inkwash-landing-hero-pill">
                <span className="inkwash-landing-eyebrow-dot" aria-hidden="true" />
                <span>中文小说去 AI 味体检 · 三阶精修 · 句级保真审计</span>
              </div>

              <h1 className="inkwash-landing-hero-title">洗去机械痕迹，保留叙事本真</h1>

              <p className="inkwash-landing-hero-subtitle">
                专为中文网文与长篇创作打造的去异精修工作台。先以滑窗与物理指纹精准定位问题段落，再按需执行定点精修、区段整洗或整章重构，全程锁死人名、数字、因果与绿段——不改人设，不丢情节。
              </p>

              <div className="inkwash-landing-hero-cta">
                {isAuthenticated && onEnterWorkbench ? (
                  <Button
                    label="返回工作台"
                    variant="primary"
                    size="lg"
                    icon={<Icon icon={ArrowRightIcon} size="sm" />}
                    onClick={onEnterWorkbench}
                  />
                ) : (
                  <>
                    <Button
                      label={capabilities.authRequired ? '立即登录进入工作台' : '立即进入工作台'}
                      variant="primary"
                      size="lg"
                      icon={<Icon icon={ArrowRightIcon} size="sm" />}
                      onClick={
                        capabilities.authRequired || !onEnterWorkbench
                          ? onOpenLogin
                          : onEnterWorkbench
                      }
                    />
                    {allowRegistration && capabilities.authRequired && (
                      <Button
                        label="免费注册账号"
                        variant="secondary"
                        size="lg"
                        onClick={onOpenRegister}
                      />
                    )}
                  </>
                )}
                <a href="#diff-showcase" className="inkwash-landing-git-link">
                  <span>查看真实对比样例</span>
                  <Icon icon={ArrowRightIcon} size="sm" />
                </a>
              </div>

              {!isAuthenticated && !allowRegistration && (
                <div className="inkwash-landing-reg-notice" role="status">
                  <Icon icon={LockClosedIcon} size="sm" />
                  <span>当前暂未开放自助注册，请联系管理员或使用已有账号登录。</span>
                </div>
              )}

              {!isAuthenticated && capabilities.authRequired && onEnterWorkbench && (
                <Button
                  label="先预览本地工作台（发起云端检测与精修需登录）"
                  variant="ghost"
                  size="sm"
                  onClick={onEnterWorkbench}
                />
              )}

              <div className="inkwash-landing-hero-facts">
                <div className="inkwash-landing-fact-card">
                  <span className="inkwash-landing-fact-kicker">三阶闭环，绿段逐字不动</span>
                  <span className="inkwash-landing-fact-desc">
                    孤立红窗定点修、连续红区无缝整洗、大面积高异味整章重构，自然绿段默认锁定保护。
                  </span>
                </div>
                <div className="inkwash-landing-fact-card">
                  <span className="inkwash-landing-fact-kicker">句级保真核验，硬伤秒回退</span>
                  <span className="inkwash-landing-fact-desc">
                    自动锁定专名、数字、时间、极性与说话人，搭配字符级 Diff 与本地版本树，按段一键复原。
                  </span>
                </div>
                <div className="inkwash-landing-fact-card">
                  <span className="inkwash-landing-fact-kicker">本地优先 · Web 与 Agent 双端打通</span>
                  <span className="inkwash-landing-fact-desc">
                    草稿与自定义模型 Key 仅存本机浏览器；内置独立 CLI 与 Agent Skill，支持主流代理直接调用。
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Diff Showcase */}
        <section id="diff-showcase" className="inkwash-landing-section inkwash-landing-section-alt">
          <div className="inkwash-landing-container">
            <div className="inkwash-landing-section-head">
              <span className="inkwash-landing-eyebrow">
                <span className="inkwash-landing-eyebrow-dot" aria-hidden="true" />
                <span>去味与保真对照 · 效果预览</span>
              </span>
              <h2 className="inkwash-landing-section-title">打散 AI 骨架，守住全部硬事实</h2>
              <p className="inkwash-landing-section-desc">
                切换不同题材与对照视图，直观查看 Inkwash
                如何清掉长定语、播报腔与模板化心理描写，同时完整保留时间、金额、编号、人物口吻与否定极性。
              </p>
            </div>

            <div className="inkwash-landing-diff-shell">
              <div className="inkwash-landing-diff-toolbar">
                <div
                  className="inkwash-landing-genre-tabs"
                  role="tablist"
                  aria-label="小说题材样例"
                >
                  {LANDING_DIFF_EXAMPLES.map((item, idx) => {
                    const isActive = item.id === activeExample.id;
                    const tabId = `${tabIdPrefix}-genre-${item.id}`;
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          genreTabRefs.current[idx] = el;
                        }}
                        id={tabId}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        tabIndex={isActive ? 0 : -1}
                        className="inkwash-landing-genre-tab"
                        onClick={() => setSelectedExampleId(item.id)}
                        onKeyDown={(e) =>
                          handleTabKeyDown(
                            e,
                            idx,
                            LANDING_DIFF_EXAMPLES.length,
                            (nextIdx) => setSelectedExampleId(LANDING_DIFF_EXAMPLES[nextIdx]!.id),
                            genreTabRefs,
                          )
                        }
                      >
                        {item.genre}
                      </button>
                    );
                  })}
                </div>

                <SegmentedControl
                  label="差异展示模式"
                  size="sm"
                  value={diffViewMode}
                  onChange={(value) => {
                    if (value === 'inline' || value === 'split') {
                      setDiffViewMode(value);
                    }
                  }}
                >
                  <SegmentedControlItem value="inline" label="行内 Diff" />
                  <SegmentedControlItem value="split" label="并排对照" />
                </SegmentedControl>
              </div>

              <div
                role="tabpanel"
                aria-labelledby={`${tabIdPrefix}-genre-${activeExample.id}`}
                tabIndex={0}
                className="inkwash-landing-tabpanel"
              >
                <div className="inkwash-landing-diff-metrics">
                  <div className="inkwash-landing-diff-meta-title">
                    <span className="inkwash-landing-diff-title">{activeExample.title}</span>
                    <span className="inkwash-landing-diff-chapter">
                      {activeExample.chapterHint}
                    </span>
                  </div>

                  <div className="inkwash-landing-score-group">
                    <div className="inkwash-landing-score-pill">
                      <span>AI 特征分</span>
                      <span className="inkwash-mono inkwash-landing-score-before">
                        {activeExample.beforeAiScore.toFixed(2)}
                      </span>
                      <span aria-hidden="true">→</span>
                      <span className="inkwash-mono inkwash-landing-score-after">
                        {activeExample.afterAiScore.toFixed(2)}
                      </span>
                      <span className="inkwash-mono inkwash-landing-score-drop">
                        {formatDropPct(activeExample)}
                      </span>
                    </div>
                    <div className="inkwash-landing-score-pill">
                      <span>事实保真度</span>
                      <span className="inkwash-mono inkwash-landing-score-after">
                        {activeExample.fidelityPct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                </div>

                <div className="inkwash-landing-diff-body">
                  {diffViewMode === 'inline' ? (
                    <div className="inkwash-landing-inline-prose" aria-label="行内字符差异预览">
                      {activeExample.inlineParagraphs.map((segments, paraIdx) => (
                        <p key={`${activeExample.id}-inline-${paraIdx}`}>
                          {segments.map((seg, segIdx) => {
                            if (seg.type === 'del') {
                              return (
                                <del key={segIdx} className="inkwash-landing-del">
                                  {seg.text}
                                </del>
                              );
                            }
                            if (seg.type === 'ins') {
                              return (
                                <ins key={segIdx} className="inkwash-landing-ins">
                                  {seg.text}
                                </ins>
                              );
                            }
                            return <span key={segIdx}>{seg.text}</span>;
                          })}
                        </p>
                      ))}
                    </div>
                  ) : (
                    <div className="inkwash-landing-split-grid" aria-label="改写前后并排对比">
                      <div className="inkwash-landing-split-col" data-side="before">
                        <div className="inkwash-landing-split-head">
                          <span>润色前 · 原始草稿</span>
                          <Token
                            size="sm"
                            color="red"
                            label={`AI 分 ${activeExample.beforeAiScore.toFixed(2)}`}
                          />
                        </div>
                        <div className="inkwash-landing-split-prose">
                          {activeExample.beforeParagraphs.map((text, idx) => (
                            <p key={`${activeExample.id}-before-${idx}`}>{text}</p>
                          ))}
                        </div>
                      </div>

                      <div className="inkwash-landing-split-col" data-side="after">
                        <div className="inkwash-landing-split-head">
                          <span>润色后 · Inkwash 精修</span>
                          <Token
                            size="sm"
                            color="green"
                            label={`AI 分 ${activeExample.afterAiScore.toFixed(2)}`}
                          />
                        </div>
                        <div className="inkwash-landing-split-prose">
                          {activeExample.afterParagraphs.map((text, idx) => (
                            <p key={`${activeExample.id}-after-${idx}`}>{text}</p>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="inkwash-landing-diff-footer">
                  <div className="inkwash-landing-patterns-row">
                    <span className="inkwash-landing-pattern-label">已剔除结构特征：</span>
                    {activeExample.removedPatterns.map((pattern) => (
                      <span key={pattern} className="inkwash-landing-pattern-chip">
                        {pattern}
                      </span>
                    ))}
                  </div>
                  <div className="inkwash-landing-patterns-row">
                    <span className="inkwash-landing-pattern-label">已锁定硬事实：</span>
                    {activeExample.preservedFacts.map((fact) => (
                      <span key={fact} className="inkwash-landing-fact-chip">
                        {fact}
                      </span>
                    ))}
                  </div>
                  <p className="inkwash-landing-editorial-note">
                    <strong>精修要点：</strong>
                    {activeExample.editorialNote}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Three-Tier Workflow Section */}
        <section id="engine" className="inkwash-landing-section">
          <div className="inkwash-landing-container">
            <div className="inkwash-landing-section-head">
              <span className="inkwash-landing-eyebrow">
                <span className="inkwash-landing-eyebrow-dot" aria-hidden="true" />
                <span>三阶工作流 · 透明可控闭环</span>
              </span>
              <h2 className="inkwash-landing-section-title">
                先体检定位，再分阶精修，最后保真审计
              </h2>
              <p className="inkwash-landing-section-desc">
                不同于黑盒式的一键重写，Inkwash
                把体检、三阶去味引擎与外部审校助手拆分为透明闭环，作者始终握有每一段的终稿决定权。
              </p>
            </div>

            <div className="inkwash-landing-engine-grid">
              {ENGINE_STAGES.map((stage) => (
                <article key={stage.step} className="inkwash-landing-engine-card">
                  <span className="inkwash-landing-engine-step">STEP {stage.step}</span>
                  <div>
                    <h3 className="inkwash-landing-engine-title">{stage.title}</h3>
                    <div className="inkwash-landing-engine-sub">{stage.subtitle}</div>
                  </div>
                  <p className="inkwash-landing-engine-desc">{stage.description}</p>
                  <ul className="inkwash-landing-engine-list">
                    {stage.highlights.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* Access & Open-Source Architecture Section */}
        <section id="architecture" className="inkwash-landing-section inkwash-landing-section-alt">
          <div className="inkwash-landing-container">
            <div className="inkwash-landing-section-head">
              <span className="inkwash-landing-eyebrow">
                <span className="inkwash-landing-eyebrow-dot" aria-hidden="true" />
                <span>多端接入 · 开源可自托管</span>
              </span>
              <h2 className="inkwash-landing-section-title">
                浏览器、CLI 技能与私有部署，一套架构全打通
              </h2>
              <p className="inkwash-landing-section-desc">
                全栈 TypeScript Monorepo，核心协议与保真雷达单一事实源复用——写手可直接在浏览器使用，开发者与
                Agent 可经 CLI 技能包自动化集成，也可按需自托管团队网关。
              </p>
            </div>

            <div className="inkwash-landing-arch-grid">
              <div className="inkwash-landing-module-list">
                {ARCHITECTURE_MODULES.map((mod) => (
                  <div key={mod.packageName} className="inkwash-landing-module-card">
                    <div className="inkwash-landing-module-head">
                      <span className="inkwash-landing-module-name">{mod.name}</span>
                      <span className="inkwash-landing-module-pkg">{mod.packageName}</span>
                    </div>
                    <span className="inkwash-meta-text">{mod.role}</span>
                    <p className="inkwash-landing-module-detail">{mod.detail}</p>
                  </div>
                ))}
              </div>

              <div className="inkwash-landing-repo-panel">
                <div
                  className="inkwash-landing-genre-tabs"
                  role="tablist"
                  aria-label="使用与接入方式"
                >
                  {ACCESS_MODES.map((mode, idx) => {
                    const isActive = mode.id === activeAccess.id;
                    const tabId = `${tabIdPrefix}-access-${mode.id}`;
                    return (
                      <button
                        key={mode.id}
                        ref={(el) => {
                          accessTabRefs.current[idx] = el;
                        }}
                        id={tabId}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        tabIndex={isActive ? 0 : -1}
                        className="inkwash-landing-genre-tab"
                        onClick={() => setSelectedAccessId(mode.id)}
                        onKeyDown={(e) =>
                          handleTabKeyDown(
                            e,
                            idx,
                            ACCESS_MODES.length,
                            (nextIdx) => setSelectedAccessId(ACCESS_MODES[nextIdx]!.id),
                            accessTabRefs,
                          )
                        }
                      >
                        {mode.label}
                      </button>
                    );
                  })}
                </div>

                <div
                  role="tabpanel"
                  aria-labelledby={`${tabIdPrefix}-access-${activeAccess.id}`}
                  tabIndex={0}
                  className="inkwash-landing-access-body"
                >
                  <div>
                    <h3 className="inkwash-landing-engine-title">{activeAccess.title}</h3>
                    <p className="inkwash-landing-engine-desc" style={{ marginTop: 6 }}>
                      {activeAccess.description}
                    </p>
                  </div>

                  <pre className="inkwash-landing-code-block">
                    <code>
                      {activeAccess.id === 'docker'
                        ? activeAccess.code.replace(DEFAULT_GIT_REPO_URL, gitRepoUrl)
                        : activeAccess.code}
                    </code>
                  </pre>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  <a
                    href={gitRepoUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inkwash-landing-git-link"
                  >
                    <GitHubMark width={16} height={16} />
                    <span>访问 GitHub 仓库</span>
                    <Icon icon={ArrowTopRightOnSquareIcon} size="sm" />
                  </a>
                  <Button
                    label={isAuthenticated && onEnterWorkbench ? '进入工作台' : '登录体验工作台'}
                    variant="primary"
                    size="md"
                    onClick={isAuthenticated && onEnterWorkbench ? onEnterWorkbench : onOpenLogin}
                  />
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Bottom CTA */}
        <section className="inkwash-landing-section">
          <div className="inkwash-landing-container">
            <div className="inkwash-landing-cta-box">
              <h2 className="inkwash-landing-section-title">准备好打磨你的下一章了吗？</h2>
              <p className="inkwash-landing-section-desc" style={{ maxWidth: 540 }}>
                进入 Inkwash 洗墨工作台，粘贴草稿或导入章节，立即体验句段体检、三阶去味与字符级保真对照。
              </p>
              <div className="inkwash-landing-hero-cta">
                {isAuthenticated && onEnterWorkbench ? (
                  <Button
                    label="返回工作台"
                    variant="primary"
                    size="lg"
                    onClick={onEnterWorkbench}
                  />
                ) : (
                  <>
                    <Button
                      label={capabilities.authRequired ? '登录进入工作台' : '进入工作台'}
                      variant="primary"
                      size="lg"
                      onClick={
                        capabilities.authRequired || !onEnterWorkbench
                          ? onOpenLogin
                          : onEnterWorkbench
                      }
                    />
                    {allowRegistration && capabilities.authRequired && (
                      <Button
                        label="注册新账号"
                        variant="secondary"
                        size="lg"
                        onClick={onOpenRegister}
                      />
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="inkwash-landing-footer">
        <div className="inkwash-landing-footer-inner">
          <div className="inkwash-landing-brand">
            <img
              src="/favicon.svg"
              alt=""
              aria-hidden="true"
              width={20}
              height={20}
              className="inkwash-landing-brand-logo"
            />
            <span>Inkwash 洗墨 · 中文小说去 AI 味精修工作台</span>
          </div>
          <a
            href={gitRepoUrl}
            target="_blank"
            rel="noreferrer"
            className="inkwash-landing-nav-link"
          >
            <GitHubMark width={15} height={15} />
            <span>GitHub 开源仓库</span>
          </a>
        </div>
      </footer>
    </div>
  );
}

export default LandingPage;
