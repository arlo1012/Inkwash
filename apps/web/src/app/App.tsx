import type { AnchorHTMLAttributes, Ref } from 'react';
import { BrowserRouter, Link as ReactRouterLink } from 'react-router';
import { Theme } from '@astryxdesign/core/theme';
import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import zhCN from '@astryxdesign/core/locales/zh-CN.generated.js';
import { LayerProvider } from '@astryxdesign/core/Layer';
import { LinkProvider, type LinkComponentType } from '@astryxdesign/core/Link';
import { stoneTheme } from '@astryxdesign/theme-stone/built';
import { Center } from '@astryxdesign/core/Center';
import { Text } from '@astryxdesign/core/Text';
import { AppSessionProvider, useAppSession } from './AppSessionContext';
import { AppRouter } from './router';

const componentMessages = { 'zh-CN': zhCN };
const componentOverrides = {
  'zh-CN': { '@astryx.field.required': '*' },
};

interface RouterLinkAdapterProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  to?: string;
  ref?: Ref<HTMLAnchorElement>;
}

function isExternalHref(dest: string): boolean {
  return /^(https?:|mailto:|tel:|#)/i.test(dest);
}

function RouterLinkAdapter({ href, to, target, ref, ...rest }: RouterLinkAdapterProps) {
  const destination = to ?? href;
  if (!destination || target === '_blank' || isExternalHref(destination)) {
    return <a ref={ref} href={destination} target={target} {...rest} />;
  }
  return <ReactRouterLink ref={ref} to={destination} target={target} {...rest} />;
}

const AstryxRouterLink = RouterLinkAdapter as LinkComponentType;

function AppShellRoot() {
  const { capabilities, themeMode } = useAppSession();

  return (
    <Theme theme={stoneTheme} mode={themeMode}>
      <InternationalizationProvider
        locale="zh-CN"
        messages={componentMessages}
        overrides={componentOverrides}
      >
        <LinkProvider component={AstryxRouterLink}>
          <LayerProvider toast={{ position: 'bottomStart', maxVisible: 2 }}>
            {!capabilities ? (
              <Center axis="both" style={{ height: '100dvh' }}>
                <Text type="body" color="secondary">
                  正在连接工作台服务…
                </Text>
              </Center>
            ) : (
              <AppRouter />
            )}
          </LayerProvider>
        </LinkProvider>
      </InternationalizationProvider>
    </Theme>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppSessionProvider>
        <AppShellRoot />
      </AppSessionProvider>
    </BrowserRouter>
  );
}
