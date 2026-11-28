import { Plugin } from "obsidian";
import { CampaignitzSettings, CampaignitzSettingTab, DEFAULT_SETTINGS } from "./settings";
import { CampaignTimelineView, VIEW_TYPE_CAMPAIGN_TIMELINE } from "./views/CampaignTimelineView";
import { parseCanonEvents, parseSessions, parseSidequests, buildSidequestEvents } from "./services/parser";
import { buildTimelineSVG, observeTimelineResize, TimelineData } from "./components/TimelineSVG";

export default class CampaignitzPlugin extends Plugin {
    settings: CampaignitzSettings = DEFAULT_SETTINGS;

    async onload(): Promise<void> {
        await this.loadSettings();

        this.registerView(VIEW_TYPE_CAMPAIGN_TIMELINE, (leaf) => new CampaignTimelineView(leaf, this));

        this.addRibbonIcon("map", "Open Campaign Timeline", () => {
            void this.activateView();
        });

        this.addCommand({
            id: "open-campaign-timeline",
            name: "Open Campaign Timeline",
            callback: () => {
                void this.activateView();
            },
        });

        this.addSettingTab(new CampaignitzSettingTab(this.app, this));

        this.registerMarkdownCodeBlockProcessor("campaignitz", async (source, el) => {
            const lines = source.trim().split("\n").reduce<Record<string, string>>((acc, line) => {
                const [key, ...rest] = line.split(":");
                if (key && rest.length) acc[key.trim()] = rest.join(":").trim();
                return acc;
            }, {});

            const height = lines["height"] || "500px";
            el.addClass("campaignitz-embed");
            el.setCssStyles({ height, overflow: "hidden", position: "relative" });

            const settings = this.settings;
            const { events, actLabels } = await parseCanonEvents(this.app, settings.canonEventsPath);
            const sidequests = settings.sidequestsFolder
                ? await parseSidequests(this.app, settings.sidequestsFolder)
                : [];
            const sessions = await parseSessions(this.app, settings.sessionsFolder);
            events.push(...buildSidequestEvents(sidequests, sessions, settings.sidequestPlotline));

            const data: TimelineData = {
                events,
                sessions,
                actLabels,
                plotlines: settings.plotlines,
                actCount: settings.actCount,
            };

            buildTimelineSVG(el, data, this.app);
            this.register(observeTimelineResize(el, settings.actCount, () => buildTimelineSVG(el, data, this.app)));
        });
    }

    async loadSettings(): Promise<void> {
        const loaded = ((await this.loadData()) ?? {}) as Partial<CampaignitzSettings>;
        this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
    }

    async saveSettings(): Promise<void> {
        await this.saveData(this.settings);
    }

    async activateView(): Promise<void> {
        const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_CAMPAIGN_TIMELINE);
        if (existing.length) {
            await this.app.workspace.revealLeaf(existing[0]);
            return;
        }

        const leaf = this.app.workspace.getLeaf("tab");
        await leaf.setViewState({
            type: VIEW_TYPE_CAMPAIGN_TIMELINE,
            active: true,
        });
        await this.app.workspace.revealLeaf(leaf);
    }
}
