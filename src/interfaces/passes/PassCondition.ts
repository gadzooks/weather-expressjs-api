// Mountain pass conditions from WSDOT, as served by GET /passes.

export interface PassRestriction {
  /** e.g. "Eastbound" */
  direction: string;
  /** e.g. "Traction Tires Advised, Oversize Vehicles Prohibited." */
  text: string;
}

export interface PassCondition {
  /** WSDOT MountainPassId (11 = Snoqualmie, 10 = Stevens, ...) */
  id: number;
  /** e.g. "Snoqualmie Pass I-90" */
  name: string;
  elevationFt: number | null;
  temperatureF: number | null;
  /** e.g. "Overcast"; "" when WSDOT gives none */
  weather: string;
  /** e.g. "Bare and wet" */
  roadCondition: string;
  /** Usually one per direction; empty restriction texts are left out */
  restrictions: PassRestriction[];
  travelAdvisory: boolean;
  /** When WSDOT last updated the report (ISO 8601, UTC) */
  updatedAt: string | null;
}

export interface PassConditionsResponse {
  passes: PassCondition[];
  /** When the Worker fetched them from WSDOT (ISO 8601) */
  fetchedAt: string;
}
