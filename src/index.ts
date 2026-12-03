/**
 * The package entry: `version` and the local authoring studio. Contract types live in `./contracts/index.ts`; every
 * studio function is local and deterministic, and none opens a network listener, merges, or deploys.
 */
export const version = "0.2.8";

export {
  addStudioAsset,
  detectStudioConflict,
  editStudioBlock,
  editStudioFrontMatter,
  listStudio,
  previewStudioPage,
  proposeStudioPublish,
  readStudioBlock,
  readStudioFrontMatter,
  startStudioSession,
  StudioError,
} from "./authoring/studio.ts";
export type {
  StudioAsset,
  StudioAssetEdit,
  StudioAssetResult,
  StudioBlockContext,
  StudioBlockEdit,
  StudioBlockRead,
  StudioBlockRef,
  StudioBlockRequest,
  StudioCollection,
  StudioConflict,
  StudioFrontMatterEdit,
  StudioFrontMatterField,
  StudioFrontMatterRead,
  StudioListener,
  StudioListing,
  StudioPage,
  StudioPreview,
  StudioPreviewRequest,
  StudioPreviewResult,
  StudioPublishProposal,
  StudioPublishRequest,
  StudioReceipt,
  StudioSaveResult,
  StudioSession,
  StudioSnapshot,
  StudioStartOptions,
  StudioVersion,
} from "./contracts/authoring-studio.ts";
