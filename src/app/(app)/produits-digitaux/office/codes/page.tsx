import { FamilyCodesPage } from "../../_components/family-codes";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default function OfficeCodesPage({ searchParams }: { searchParams?: Promise<SearchParams> }) {
  return <FamilyCodesPage familyId="office" searchParams={searchParams} />;
}
