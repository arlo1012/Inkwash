import { BrowserRouter } from 'react-router';
import { Theme } from '@astryxdesign/core/theme';
import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import zhCN from '@astryxdesign/core/locales/zh-CN.generated.js';
import { LayerProvider } from '@astryxdesign/core';
import { stoneTheme } from '@astryxdesign/theme-stone/built';
import { Center } from '@astryxdesign/core/Center';
import { Text } from '@astryxdesign/core/Text';
import { AppSessionProvider, useAppSession } from './AppSessionContext';
import { AppRouter } from './router';

const componentMessages = { 'zh-CN': zhCN };
const componentOverrides = {
  'zh-CN': { '@astryx.field.required': '*' },
};

function AppShellRoot() {
  const { capabilities, themeMode } = useAppSession();

  return (
    <Theme theme={stoneTheme} mode={themeMode}>
      <InternationalizationProvider
        locale="zh-CN"
        messages={componentMessages}
        overrides={componentOverrides}
      >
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
