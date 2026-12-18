import { AppHeader } from "@/components/app-shell/app-header";
import { NewProjectWizard } from "@/components/projects/new-project-wizard";

export const runtime = "nodejs";
export const maxDuration = 60;

export default function NewProjectPage() {
  return (
    <>
      <AppHeader />
      <main className="flex flex-1 flex-col">
        <NewProjectWizard />
      </main>
    </>
  );
}
