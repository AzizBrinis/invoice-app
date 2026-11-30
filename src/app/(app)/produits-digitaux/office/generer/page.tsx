import { FamilyGeneratePage } from "../../_components/family-generate";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default function OfficeGeneratePage({ searchParams }: { searchParams?: Promise<SearchParams> }) {
  return <FamilyGeneratePage familyId="office" searchParams={searchParams} />;
}
