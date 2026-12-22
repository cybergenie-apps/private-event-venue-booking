import { PrintRecord } from "@/components/print-record";
export const metadata={title:"Document | Venue Booking",robots:{index:false,follow:false}};
export default async function PrintPage({searchParams}:{searchParams:Promise<{id?:string}>}) {
  return <PrintRecord id={(await searchParams).id ?? ""}/>;
}
