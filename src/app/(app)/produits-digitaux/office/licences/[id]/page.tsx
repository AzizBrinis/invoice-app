import { FamilyLicenceDetailPage } from "../../../_components/family-licence-detail";

export const dynamic = "force-dynamic";

type Params = { id: string };
type SearchParams = Record<string, string | string[] | undefined>;

export default function OfficeLicenceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams?: Promise<SearchParams>;
}) {
  return <FamilyLicenceDetailPage familyId="office" params={params} searchParams={searchParams} />;
}
