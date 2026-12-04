import { useEffect } from 'react';
import { Stack, router, ThemeProvider as NavThemeProvider, DarkTheme, DefaultTheme } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import * as Notifications from 'expo-notifications';
import { ThemeProvider, useTheme } from '@/lib/theme';
import { initSession, session, startServices } from '@/lib/session';
import { handleNotificationResponse } from '@/lib/notifications';

initSession();

function Navigation() {
  const { t, scheme } = useTheme();
  const { paired } = session.use();

  useEffect(() => { if (paired) startServices(); }, [paired]);

  useEffect(() => {
    const open = (r: Notifications.NotificationResponse) => {
      const href = handleNotificationResponse(r);
      if (href && href !== '/') setTimeout(() => router.push(href as any), 300);
    };
    const last = Notifications.getLastNotificationResponse();
    if (last) open(last);
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => sub.remove();
  }, []);

  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const navTheme = { ...base, colors: { ...base.colors, primary: t.accent, background: t.chrome, card: t.card, text: t.text, border: t.border } };
  const pushed = { headerShown: true, statusBarStyle: (scheme === 'dark' ? 'light' : 'dark') as 'light' | 'dark', headerTintColor: t.accent, headerStyle: { backgroundColor: t.card }, headerTitleStyle: { color: t.text }, headerShadowVisible: false, contentStyle: { backgroundColor: t.card }, headerBackButtonDisplayMode: 'minimal' as const };

  return (
    <NavThemeProvider value={navTheme}>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false, statusBarStyle: 'light', contentStyle: { backgroundColor: t.chrome } }}>
        <Stack.Protected guard={paired}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="task/[id]" options={{ presentation: 'modal', contentStyle: { backgroundColor: t.card } }} />
          <Stack.Screen name="capture" options={{
            presentation: 'formSheet', sheetAllowedDetents: 'fitToContents', sheetGrabberVisible: true, sheetCornerRadius: 24,
            contentStyle: { backgroundColor: t.card },
          }} />
          <Stack.Screen name="list/[id]" options={{ ...pushed, title: '', headerLargeTitle: true }} />
          <Stack.Screen name="note/[id]" options={{ ...pushed, title: '' }} />
          <Stack.Screen name="event/[id]" options={{ ...pushed, title: 'Evento', presentation: 'modal' }} />
          <Stack.Screen name="automation" options={{ ...pushed, title: 'Automação', headerLargeTitle: true, contentStyle: { backgroundColor: t.surface }, headerStyle: { backgroundColor: t.surface } }} />
          <Stack.Screen name="run/[id]" options={{ ...pushed, title: 'Execução' }} />
          <Stack.Screen name="settings" options={{ ...pushed, title: 'Ajustes', headerLargeTitle: true, contentStyle: { backgroundColor: t.surface }, headerStyle: { backgroundColor: t.surface } }} />
          <Stack.Screen name="search" options={{ ...pushed, title: 'Buscar', presentation: 'modal' }} />
        </Stack.Protected>
        <Stack.Protected guard={!paired}>
          <Stack.Screen name="pair" options={{ gestureEnabled: false }} />
        </Stack.Protected>
      </Stack>
    </NavThemeProvider>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider>
        <Navigation />
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
