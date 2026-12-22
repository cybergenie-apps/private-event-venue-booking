import { AppError,e164 } from "./validation";
import { stringValue,type RecordData,type Profile } from "./model";

export const smsNoticeVersion="booking-texts-2026-12";
export const smsPurpose="transactional_booking";

export function privacyNoticeUrl() {
  const configured=process.env.PRIVACY_NOTICE_URL;
  if (!configured) return null;
  try {
    const url=new URL(configured);
    return url.protocol==="https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function hasSmsEvidence(data:RecordData,phone:string) {
  return data.sms_consent===true && data.sms_consent_phone===phone && !!data.sms_consent_recorded_at &&
    data.sms_consent_purpose===smsPurpose && !!data.sms_consent_notice && data.sms_consent_source==="operator_confirmation";
}

export function confirmContactDetails(data:RecordData,previous:RecordData|undefined,profile?:Profile) {
  const email=stringValue(data.email);
  const phone=e164(stringValue(data.phone));
  if (previous?.email!==data.email && previous?.identity_state) {
    data.identity_state="provisional";
    data.identity_email=null;
    data.identity_verified_at=null;
    data.identity_source=null;
  }
  if (profile && data.confirm_identity===true) {
    if (!email) throw new AppError("Add and confirm the customer's email address.");
    data.identity_state="staff_confirmed";
    data.identity_email=email;
    data.identity_verified_at=new Date().toISOString();
    data.identity_source="operator_confirmation";
    data.identity_confirmed_by=profile.id;
  }
  if (previous && e164(stringValue(previous.phone))!==phone || data.sms_consent!==true) {
    data.sms_consent_phone=null;
    data.sms_consent_recorded_at=null;
  }
  if (profile && data.confirm_sms===true) {
    if (!phone || data.sms_consent!==true) throw new AppError("Confirm the customer's mobile number and permission for texts.");
    data.sms_consent_phone=phone;
    data.sms_consent_recorded_at=new Date().toISOString();
    data.sms_consent_source="operator_confirmation";
    data.sms_consent_purpose=smsPurpose;
    data.sms_consent_notice=smsNoticeVersion;
    data.sms_consent_privacy_url=privacyNoticeUrl();
    data.sms_consent_confirmed_by=profile.id;
  }
  data.confirm_identity=false;
  data.confirm_sms=false;
}
