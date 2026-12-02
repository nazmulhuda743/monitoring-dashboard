import { Background } from "@/components/dashboard/Background";
import { BriefProvider } from "@/components/dashboard/BriefProvider";
import { ClientsSection } from "@/components/dashboard/ClientsSection";
import { ContentSection } from "@/components/dashboard/ContentSection";
import { DecisionsSection } from "@/components/dashboard/DecisionsSection";
import { EnergySection } from "@/components/dashboard/EnergySection";
import { EverythingElseSection } from "@/components/dashboard/EverythingElseSection";
import { Hero } from "@/components/dashboard/Hero";
import { NeedsSection } from "@/components/dashboard/NeedsSection";
import { ProjectsSection } from "@/components/dashboard/ProjectsSection";
import { Sidebar } from "@/components/dashboard/Sidebar";
import { SummaryCards } from "@/components/dashboard/SummaryCards";
import { SupportSection } from "@/components/dashboard/SupportSection";
import { WaitingSection } from "@/components/dashboard/WaitingSection";
import { getSupportData } from "@/data/live";

export default async function MorningBrief() {
  const support = await getSupportData();
  return (
    <BriefProvider>
      <div id="top" className="relative min-h-screen bg-ink text-fg">
        <Background />
        <div className="relative z-[1] flex min-h-screen">
          <Sidebar />
          <main className="min-w-0 flex-1 px-[clamp(20px,4vw,56px)] pt-7 pb-[120px]">
            <div className="mx-auto flex max-w-[1180px] flex-col gap-[104px]">
              <div className="flex flex-col gap-4">
                <Hero />
                <EnergySection />
                <SummaryCards />
              </div>
              <NeedsSection />
              <WaitingSection />
              <ProjectsSection />
              <ClientsSection />
              <ContentSection />
              <SupportSection summary={support.summary} teams={support.teams} />
              <DecisionsSection />
              <EverythingElseSection checks={support.checks} />
            </div>
          </main>
        </div>
      </div>
    </BriefProvider>
  );
}
