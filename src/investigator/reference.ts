// Two independent fine meshes per drum. The target spectrum of a hidden drum comes from its reference mesh; every
// shape the investigator scores (search results, candidates) is solved on a scoring mesh with another seed. No
// candidate can then match the target exactly, not even the hidden drum itself: all fits are at mesh-noise level.
export const SCORING_SEED = 1;
export const REFERENCE_SEED = 7;
