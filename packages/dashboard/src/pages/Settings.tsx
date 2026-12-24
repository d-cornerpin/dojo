import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';
import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';
import { PlaudSettings } from '../components/PlaudSettings';
import { GitHubSettings } from '../components/GitHubSettings';
import { TwilioSettings } from '../components/TwilioSettings';
import { ScreenShareSettings } from '../components/ScreenSharePanel';
import { IMBridgeSettings } from '../components/settings/IMBridgeSettings';
import { PlatformTab } from '../components/settings/PlatformTab';
import { ProvidersTab } from '../components/settings/ProvidersTab';
import { ModelsTab } from '../components/settings/ModelsTab';
import { ProfileTab } from '../components/settings/ProfileTab';
import { RouterTab } from '../components/settings/RouterTab';
import { SecurityTab } from '../components/settings/SecurityTab';
import { DreamingTab } from '../components/settings/DreamingTab';
import { UpdateTab } from '../components/settings/UpdateTab';
import { VoiceTab } from '../components/settings/VoiceTab';
import { PanelHead } from '../components/PanelHead';
import { SETTINGS_TABS, isTab, type Tab } from '../lib/settings-tabs';
import { Cards, Note, openCard, Tabs } from '../components/ui';

export const Settings = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  // The channel cards live under 'channels'; old deep links map forward so
  // bookmarks don't 404.
  const mappedTab =
    rawTab === 'workspace' || rawTab === 'microsoft' || rawTab === 'imessage'
      ? 'channels'
      : rawTab;
  // An unknown name (old bookmark, typo) falls back to the first tab and the link is corrected.
  const tabFromUrl: Tab | null = isTab(mappedTab) ? mappedTab : null;
  const [activeTab, setActiveTab] = useState<Tab>(tabFromUrl || 'platform');

  // Sync tab with URL query param so mobile hamburger sub-menu links work
  useEffect(() => {
    if (tabFromUrl && tabFromUrl !== activeTab) {
      setActiveTab(tabFromUrl);
    }
    if (rawTab !== null && !tabFromUrl) setSearchParams({ tab: 'platform' }, { replace: true });
  }, [tabFromUrl]);

  // Agent-driven deep-link: when navigated with ?section=, open and scroll to the
  // matching card or row once its tab has rendered. Matches against the words of
  // card titles, then row names, then group labels, so no anchors are needed.
  // The agent emits this via the open_settings tool (ui:navigate -> URL).
  const sectionParam = searchParams.get('section');
  useEffect(() => {
    if (!sectionParam) return;
    const want = sectionParam.trim().toLowerCase();
    if (!want) return;
    const tryScroll = (): boolean => {
      const match = ['.card .t-title', '.row__name .t-field', 'section > .t-label']
        .flatMap((s) => [...document.querySelectorAll<HTMLElement>(s)])
        .find((t) => (t.textContent ?? '').trim().toLowerCase().includes(want));
      if (!match) return false;
      openCard(match);
      (match.closest('.row, .card, section') ?? match).scrollIntoView({ behavior: 'smooth', block: 'start' });
      return true;
    };
    if (tryScroll()) return;
    // The tab content may still be mounting, retry a few times, then give up
    // (tab-level navigation already landed them in the right place).
    const timers = [60, 180, 400].map(d => window.setTimeout(tryScroll, d));
    return () => { timers.forEach(clearTimeout); };
  }, [activeTab, sectionParam]);

  const handleTabChange = (tab: Tab) => {
    setActiveTab(tab);
    setSearchParams({ tab });
  };

  return (
    <>
      <PanelHead title="Settings" />
      <div className="toolbar">
        <Tabs value={activeTab} options={SETTINGS_TABS.map((t) => ({ v: t.key, l: t.label }))} onChange={handleTabChange} />
      </div>

      {/* Tab Content */}
      {activeTab === 'platform' && <PlatformTab />}
      {activeTab === 'providers' && <ProvidersTab />}
      {activeTab === 'models' && <ModelsTab />}
      {activeTab === 'router' && <RouterTab />}
      {activeTab === 'profile' && <ProfileTab />}
      {activeTab === 'security' && <SecurityTab />}
      {activeTab === 'sensei' && <DreamingTab />}
      {activeTab === 'channels' && (
        <>
          {/* Google and Microsoft send their sign-in back to the address the dashboard was opened on, which they accept only for this Mac. */}
          {!['localhost', '127.0.0.1'].includes(window.location.hostname) && (
            <Note kind="warn" className="max-w-4xl mb-3">
              To connect a Google or Microsoft account, open the dashboard on the Mac that runs the Dojo. A sign-in started from another device does not come back. Once connected, the account works from anywhere.
            </Note>
          )}
          <Cards>
            <IMBridgeSettings />
            <TwilioSettings />
            <GoogleWorkspaceSettings />
            <MicrosoftWorkspaceSettings />
          </Cards>
        </>
      )}
      {activeTab === 'integrations' && (
        <Cards>
          <ScreenShareSettings />
          <PlaudSettings />
          <GitHubSettings />
        </Cards>
      )}
      {activeTab === 'voice' && <VoiceTab />}
      {activeTab === 'update' && <UpdateTab />}
    </>
  );
};
