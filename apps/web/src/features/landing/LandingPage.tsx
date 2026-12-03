import { useMemo, useState, type ComponentType, type SVGProps } from 'react';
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
  ARCHITECTURE_MODULES,
  ENGINE_STAGES,
  LANDING_DIFF_EXAMPLES,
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

  const isAuthenticated = Boolean(capabilities.user);
  const allowRegistration = resolveAllowRegistration(capabilities);
  const gitRepoUrl = useMemo(() => resolveGitRepoUrl(), []);
  const activeExample =
    LANDING_DIFF_EXAMPLES.find((item) => item.id === selectedExampleId) ?? LANDING_DIFF_EXAMPLES[0];

  const isDark = themeMode === 'dark';
  const toggleTheme = () => {
    onChangeThemeMode(isDark ? 'light' : 'dark');
  };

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
              <span className="inkwash-landing-brand-title">Inkwash</span>
            </button>
          ) : (
            <a href="#top" className="inkwash-landing-brand" aria-label="Inkwash 首页">
              <span className="inkwash-landing-brand-title">Inkwash</span>
            </a>
          )}

          <nav className="inkwash-landing-nav" aria-label="页面导航">
            <a href="#diff-showcase" className="inkwash-landing-nav-link">
              效果对比
            </a>
            <a href="#engine" className="inkwash-landing-nav-link">
              核心引擎
            </a>
            <a href="#architecture" className="inkwash-landing-nav-link">
              开源架构
            </a>
            <a
              href={gitRepoUrl}
              target="_blank"
              rel="noreferrer"
              className="inkwash-landing-nav-link"
            >
              <GitHubMark width={15} height={15} />
              <span>Git 仓库</span>
            </a>
          </nav>

          <div className="inkwash-landing-header-actions">
            <IconButton
              label={isDark ? '切换浅色外观' : '切换深色外观'}
              tooltip={isDark ? '切换浅色外观' : '切换深色外观'}
              size="sm"
              variant="ghost"
              icon={<Icon icon={isDark ? SunIcon : MoonIcon} size="sm" />}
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
                <span>开源 · 中文小说去 AI 味诊断、局部精修与保真审计工作台</span>
              </div>

              <h1 className="inkwash-landing-hero-title">洗去机械痕迹，保留叙事本真</h1>

              <p className="inkwash-landing-hero-subtitle">
                面向中文网文与长篇创作的双引擎精修工作台。先以滑窗模型定位高频 AI
                套话与异常句段，再做上下文感知的局部外科式润色，并以字符级 Diff
                与版本历史全程审计保真度——不改人设，不丢情节。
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
                      label="立即登录进入工作台"
                      variant="primary"
                      size="lg"
                      icon={<Icon icon={ArrowRightIcon} size="sm" />}
                      onClick={onOpenLogin}
                    />
                    {allowRegistration && (
                      <Button
                        label="免费注册账号"
                        variant="secondary"
                        size="lg"
                        onClick={onOpenRegister}
                      />
                    )}
                  </>
                )}
                <a
                  href={gitRepoUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inkwash-landing-git-link"
                >
                  <GitHubMark width={16} height={16} />
                  <span>查看 Git 仓库</span>
                  <Icon icon={ArrowTopRightOnSquareIcon} size="sm" />
                </a>
              </div>

              {!isAuthenticated && !allowRegistration && (
                <div className="inkwash-landing-reg-notice" role="status">
                  <Icon icon={LockClosedIcon} size="sm" />
                  <span>当前暂未开放自助注册，请联系管理员或使用已有账号登录。</span>
                </div>
              )}

              {!isAuthenticated && onEnterWorkbench && (
                <Button
                  label={
                    capabilities.authRequired
                      ? '直接进入工作台（执行检测与精修需登录）'
                      : '当前为免登录模式，直接进入本地工作台'
                  }
                  variant="ghost"
                  size="sm"
                  onClick={onEnterWorkbench}
                />
              )}

              <div className="inkwash-landing-hero-facts">
                <div className="inkwash-landing-fact-card">
                  <span className="inkwash-landing-fact-kicker">登录后进入专属工作台</span>
                  <span className="inkwash-landing-fact-desc">
                    支持 OAuth
                    第三方账号与自用口令门禁，登录后即可开启云端检测额度与完整精修工作区。
                  </span>
                </div>
                <div className="inkwash-landing-fact-card">
                  <span className="inkwash-landing-fact-kicker">本地优先与密钥零上传</span>
                  <span className="inkwash-landing-fact-desc">
                    小说草稿、历史版本与自定义对话模型 API Key
                    均保存在本机浏览器，不向服务端明文留存。
                  </span>
                </div>
                <div className="inkwash-landing-fact-card">
                  <span className="inkwash-landing-fact-kicker">可插拔开源架构</span>
                  <span className="inkwash-landing-fact-desc">
                    前后端与协议层全量开源，支持 Docker Compose 一键自部署，并可对接任意 OpenAI
                    兼容模型。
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
                <span>真实改写样例 · 效果对比</span>
              </span>
              <h2 className="inkwash-landing-section-title">每一处润色，清晰可见</h2>
              <p className="inkwash-landing-section-desc">
                切换不同题材样例与视图模式，直观查看 Inkwash
                如何剔除“空气凝固”“不易察觉的弧度”“瞳孔猛缩”等高频 AI 套话，同时维持 95%+
                剧情与台词保真度。
              </p>
            </div>

            <div className="inkwash-landing-diff-shell">
              <div className="inkwash-landing-diff-toolbar">
                <div
                  className="inkwash-landing-genre-tabs"
                  role="tablist"
                  aria-label="小说题材样例"
                >
                  {LANDING_DIFF_EXAMPLES.map((item) => {
                    const isActive = item.id === activeExample.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        data-active={isActive}
                        className="inkwash-landing-genre-tab"
                        onClick={() => setSelectedExampleId(item.id)}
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

              <div className="inkwash-landing-diff-metrics">
                <div className="inkwash-landing-diff-meta-title">
                  <span className="inkwash-landing-diff-title">{activeExample.title}</span>
                  <span className="inkwash-landing-diff-chapter">{activeExample.chapterHint}</span>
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
                    <span>情节保真度</span>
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
                  <span className="inkwash-landing-pattern-label">已清除高频套话：</span>
                  {activeExample.removedPatterns.map((pattern) => (
                    <span key={pattern} className="inkwash-landing-pattern-chip">
                      {pattern}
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
        </section>

        {/* Dual-Engine Workflow Section */}
        <section id="engine" className="inkwash-landing-section">
          <div className="inkwash-landing-container">
            <div className="inkwash-landing-section-head">
              <span className="inkwash-landing-eyebrow">
                <span className="inkwash-landing-eyebrow-dot" aria-hidden="true" />
                <span>模型与工作流 · 双引擎协同</span>
              </span>
              <h2 className="inkwash-landing-section-title">
                先诊断定位，再局部精修，最后保真审计
              </h2>
              <p className="inkwash-landing-section-desc">
                不同于黑盒式的整章重写工具，Inkwash
                将检测、局部精修与差异审计拆分为透明可控的三步闭环，让作者始终握有终稿决定权。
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

        {/* Open-Source Architecture Section */}
        <section id="architecture" className="inkwash-landing-section inkwash-landing-section-alt">
          <div className="inkwash-landing-container">
            <div className="inkwash-landing-section-head">
              <span className="inkwash-landing-eyebrow">
                <span className="inkwash-landing-eyebrow-dot" aria-hidden="true" />
                <span>开源架构 · 清晰可自托管</span>
              </span>
              <h2 className="inkwash-landing-section-title">轻量 Monorepo，一套代码即刻部署</h2>
              <p className="inkwash-landing-section-desc">
                采用 Web
                工作台、鉴权配额网关与共享协议层三段式解耦结构，既可单人本地运行，也可团队部署并按需开启注册门禁与积分管理。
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
                <div>
                  <h3 className="inkwash-landing-engine-title">快速启动与开源仓库</h3>
                  <p className="inkwash-landing-engine-desc" style={{ marginTop: 6 }}>
                    克隆仓库后配置环境变量，即可通过 Docker Compose 或 pnpm
                    在本地拉起完整工作台与网关服务。
                  </p>
                </div>

                <pre className="inkwash-landing-code-block">
                  <code>{`git clone ${gitRepoUrl}.git
cd Inkwash
cp .env.example .env
docker compose up -d --build`}</code>
                </pre>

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
              <p className="inkwash-landing-section-desc" style={{ maxWidth: 520 }}>
                进入 Inkwash 工作台，导入章节或粘贴草稿，立即体验句段诊断、局部洗味与双栏保真对比。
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
                      label="登录进入工作台"
                      variant="primary"
                      size="lg"
                      onClick={onOpenLogin}
                    />
                    {allowRegistration && (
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
            <span>Inkwash · 中文小说去 AI 味精修工作台</span>
          </div>
          <a
            href={gitRepoUrl}
            target="_blank"
            rel="noreferrer"
            className="inkwash-landing-nav-link"
          >
            <GitHubMark width={15} height={15} />
            <span>Git 开源仓库</span>
          </a>
        </div>
      </footer>
    </div>
  );
}

export default LandingPage;
