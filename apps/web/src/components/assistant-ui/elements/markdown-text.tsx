"use client";

import "@assistant-ui/react-markdown/styles/dot.css";

import {
  type CodeHeaderProps,
  MarkdownTextPrimitive,
  type MarkdownTextPrimitiveProps,
  memoizeMarkdownComponents,
  useIsMarkdownCodeBlock,
} from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import { type FC, memo, useMemo, useState } from "react";
import type { TextMessagePartProps } from "@assistant-ui/react";
import { CheckIcon, CopyIcon, ExternalLinkIcon, ImageIcon } from "lucide-react";

import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import { canPreload, hostOf, safeHref } from "@/components/assistant-ui/utils/href";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { cn } from "@/lib/utils";

type MarkdownTextProps = Partial<TextMessagePartProps> & {
  components?: Parameters<typeof memoizeMarkdownComponents>[0];
  componentsByLanguage?: MarkdownTextPrimitiveProps["componentsByLanguage"];
};

const isShallowEqual = (
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
) =>
  a !== undefined &&
  b !== undefined &&
  Object.keys(a).length === Object.keys(b).length &&
  Object.keys(b).every((key) => a[key] === b[key]);

const useShallowStable = <T extends Record<string, unknown> | undefined>(
  value: T,
): T => {
  const [stable, setStable] = useState(value);
  if (value !== stable && !isShallowEqual(stable, value)) {
    setStable(value);
    return value;
  }
  return stable;
};

const MarkdownTextImpl: FC<MarkdownTextProps> = ({
  components,
  componentsByLanguage,
}) => {
  const stableComponents = useShallowStable(components);
  const stableComponentsByLanguage = useShallowStable(componentsByLanguage);
  const markdownComponents = useMemo(() => {
    if (!stableComponents) return defaultComponents;
    return {
      ...defaultComponents,
      ...memoizeMarkdownComponents(stableComponents),
    };
  }, [stableComponents]);

  return (
    <MarkdownTextPrimitive
      remarkPlugins={[remarkGfm]}
      className="tw:aui-md"
      components={markdownComponents}
      componentsByLanguage={stableComponentsByLanguage}
      defer
    />
  );
};

export const MarkdownText = memo(MarkdownTextImpl);

const CodeHeader: FC<CodeHeaderProps> = ({ language, code }) => {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const onCopy = () => {
    if (!code || isCopied) return;
    copyToClipboard(code);
  };

  return (
    <div className="tw:aui-code-header-root tw:border-border/50 tw:bg-muted/50 tw:mt-3 tw:flex tw:items-center tw:justify-between tw:rounded-t-xl tw:border tw:border-b-0 tw:px-3.5 tw:py-1.5 tw:text-xs">
      <span className="tw:aui-code-header-language tw:text-muted-foreground tw:font-medium tw:lowercase">
        {language}
      </span>
      <TooltipIconButton tooltip="复制" onClick={onCopy}>
        {!isCopied && (
          <CopyIcon className="tw:animate-in tw:zoom-in-75 tw:fade-in tw:duration-150" />
        )}
        {isCopied && (
          <CheckIcon className="tw:animate-in tw:zoom-in-50 tw:fade-in tw:duration-200 tw:ease-out" />
        )}
      </TooltipIconButton>
    </div>
  );
};

const defaultComponents = memoizeMarkdownComponents({
  h1: ({ className, ...props }) => (
    <h1
      className={cn(
        "tw:aui-md-h1 tw:mt-5 tw:mb-2 tw:scroll-m-20 tw:text-xl tw:font-semibold tw:first:mt-0 tw:last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h2: ({ className, ...props }) => (
    <h2
      className={cn(
        "tw:aui-md-h2 tw:mt-5 tw:mb-2 tw:scroll-m-20 tw:text-lg tw:font-semibold tw:first:mt-0 tw:last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h3: ({ className, ...props }) => (
    <h3
      className={cn(
        "tw:aui-md-h3 tw:mt-4 tw:mb-1.5 tw:scroll-m-20 tw:text-base tw:font-semibold tw:first:mt-0 tw:last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h4: ({ className, ...props }) => (
    <h4
      className={cn(
        "tw:aui-md-h4 tw:mt-3.5 tw:mb-1 tw:scroll-m-20 tw:text-base tw:font-medium tw:first:mt-0 tw:last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h5: ({ className, ...props }) => (
    <h5
      className={cn(
        "tw:aui-md-h5 tw:mt-3 tw:mb-1 tw:text-sm tw:font-semibold tw:first:mt-0 tw:last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h6: ({ className, ...props }) => (
    <h6
      className={cn(
        "tw:aui-md-h6 tw:mt-3 tw:mb-1 tw:text-sm tw:font-medium tw:first:mt-0 tw:last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  p: ({ className, ...props }) => (
    <p
      className={cn(
        "tw:aui-md-p tw:my-3 tw:leading-relaxed tw:first:mt-0 tw:last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  a: ({ className, href, children, ...props }) => {
    const safe = safeHref(href);
    if (!safe || /^\/api(?:\/|$|\?)/i.test(safe)) {
      return (
        <span
          className={cn(
            "tw:aui-md-a-disabled tw:text-muted-foreground tw:underline tw:decoration-dotted",
            className,
          )}
        >
          {children}
        </span>
      );
    }
    const isExternal = /^(?:https?:|mailto:)/i.test(safe);
    return (
      <a
        {...props}
        href={safe}
        target={isExternal ? "_blank" : props.target}
        rel={isExternal ? "noopener noreferrer" : props.rel}
        referrerPolicy="no-referrer"
        className={cn(
          "tw:aui-md-a tw:text-primary tw:hover:text-primary/80 tw:underline tw:underline-offset-2",
          className,
        )}
      >
        {children}
      </a>
    );
  },
  img: function MarkdownImage({ className, src, alt, ...props }) {
    const [allowRemoteLoad, setAllowRemoteLoad] = useState(false);
    const rawSrc = typeof src === "string" ? src : undefined;
    const isLocalAllowed = canPreload(rawSrc, []);

    if (isLocalAllowed && rawSrc) {
      return (
        <img
          {...props}
          src={rawSrc}
          alt={alt ?? ""}
          loading="lazy"
          referrerPolicy="no-referrer"
          className={cn(
            "tw:aui-md-img tw:my-2 tw:max-w-full tw:rounded-lg",
            className,
          )}
        />
      );
    }

    const safe = safeHref(rawSrc);
    const isExternalHttp = Boolean(safe && /^https?:\/\//i.test(safe));
    if (!safe || !isExternalHttp) {
      return (
        <span className="tw:text-muted-foreground tw:inline-flex tw:items-center tw:gap-1 tw:text-xs">
          <ImageIcon className="tw:size-3.5" />
          <span>[已拦截不安全的图片地址]</span>
        </span>
      );
    }

    if (allowRemoteLoad) {
      return (
        <img
          {...props}
          src={safe}
          alt={alt ?? ""}
          loading="lazy"
          referrerPolicy="no-referrer"
          className={cn(
            "tw:aui-md-img tw:my-2 tw:max-w-full tw:rounded-lg",
            className,
          )}
        />
      );
    }

    const hostLabel = hostOf(safe) ?? "外部站点";
    const displayLabel = alt?.trim() ? `${alt} (${hostLabel})` : hostLabel;

    return (
      <span
        data-slot="markdown-external-image"
        className="tw:border-border/70 tw:bg-muted/40 tw:my-1.5 tw:inline-flex tw:flex-wrap tw:items-center tw:gap-2 tw:rounded-lg tw:border tw:px-2.5 tw:py-1.5 tw:text-xs"
      >
        <ImageIcon className="tw:text-muted-foreground tw:size-3.5 tw:shrink-0" />
        <span className="tw:text-muted-foreground">
          已阻止自动加载外部图片：{displayLabel}
        </span>
        <button
          type="button"
          onClick={() => setAllowRemoteLoad(true)}
          className="tw:text-primary tw:hover:text-primary/80 tw:cursor-pointer tw:font-medium tw:underline tw:underline-offset-2"
        >
          加载图片
        </button>
        <a
          href={safe}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
          className="tw:text-primary tw:hover:text-primary/80 tw:inline-flex tw:items-center tw:gap-0.5 tw:font-medium tw:underline tw:underline-offset-2"
        >
          <span>新标签页打开</span>
          <ExternalLinkIcon className="tw:size-3" />
        </a>
      </span>
    );
  },
  blockquote: ({ className, ...props }) => (
    <blockquote
      className={cn(
        "tw:aui-md-blockquote tw:border-muted-foreground/30 tw:text-muted-foreground tw:my-3 tw:border-s-2 tw:ps-4",
        className,
      )}
      {...props}
    />
  ),
  ul: ({ className, ...props }) => (
    <ul
      className={cn(
        "tw:aui-md-ul tw:marker:text-muted-foreground tw:my-3 tw:ms-5 tw:list-disc tw:[&>li]:mt-1",
        className,
      )}
      {...props}
    />
  ),
  ol: ({ className, ...props }) => (
    <ol
      className={cn(
        "tw:aui-md-ol tw:marker:text-muted-foreground tw:my-3 tw:ms-5 tw:list-decimal tw:[&>li]:mt-1",
        className,
      )}
      {...props}
    />
  ),
  hr: ({ className, ...props }) => (
    <hr
      className={cn("tw:aui-md-hr tw:border-muted-foreground/20 tw:my-3", className)}
      {...props}
    />
  ),
  table: ({ className, ...props }) => (
    <div className="tw:aui-md-table-wrapper tw:my-3 tw:overflow-x-auto">
      <table
        className={cn(
          "tw:aui-md-table tw:w-full tw:border-separate tw:border-spacing-0",
          className,
        )}
        {...props}
      />
    </div>
  ),
  th: ({ className, ...props }) => (
    <th
      className={cn(
        "tw:aui-md-th tw:bg-muted tw:px-3 tw:py-1.5 tw:text-start tw:font-medium tw:first:rounded-ss-lg tw:last:rounded-se-lg tw:[[align=center]]:text-center tw:[[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  td: ({ className, ...props }) => (
    <td
      className={cn(
        "tw:aui-md-td tw:border-muted-foreground/20 tw:border-s tw:border-b tw:px-3 tw:py-1.5 tw:text-start tw:last:border-e tw:[[align=center]]:text-center tw:[[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  tr: ({ className, ...props }) => (
    <tr
      className={cn(
        "tw:aui-md-tr tw:m-0 tw:border-b tw:p-0 tw:first:border-t tw:[&:last-child>td:first-child]:rounded-es-lg tw:[&:last-child>td:last-child]:rounded-ee-lg",
        className,
      )}
      {...props}
    />
  ),
  li: ({ className, ...props }) => (
    <li className={cn("tw:aui-md-li tw:leading-relaxed", className)} {...props} />
  ),
  strong: ({ className, ...props }) => (
    <strong
      className={cn("tw:aui-md-strong tw:font-semibold", className)}
      {...props}
    />
  ),
  sup: ({ className, ...props }) => (
    <sup
      className={cn("tw:aui-md-sup tw:[&>a]:text-xs tw:[&>a]:no-underline", className)}
      {...props}
    />
  ),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        "tw:aui-md-pre tw:border-border/50 tw:bg-muted/30 tw:overflow-x-auto tw:rounded-t-none tw:rounded-b-xl tw:border tw:border-t-0 tw:p-3.5 tw:text-[13px] tw:leading-relaxed",
        className,
      )}
      {...props}
    />
  ),
  code: function Code({ className, ...props }) {
    const isCodeBlock = useIsMarkdownCodeBlock();
    return (
      <code
        className={cn(
          !isCodeBlock &&
            "tw:aui-md-inline-code tw:bg-muted tw:rounded-md tw:px-1.5 tw:py-0.5 tw:font-mono tw:text-[0.85em]",
          className,
        )}
        {...props}
      />
    );
  },
  CodeHeader,
});
