import { createVisualCrossingClient } from './visualCrossingClient';

const VC_API_KEY = process.env.VC_API_KEY || 'USE_VC_API_KEY';

if (VC_API_KEY !== 'USE_VC_API_KEY') {
  console.log('VC_API_KEY has been set to some value other than the default');
}

// Node/Lambda client, configured from process.env
export const VisualCrossingApi = createVisualCrossingClient({
  apiKey: VC_API_KEY
});
