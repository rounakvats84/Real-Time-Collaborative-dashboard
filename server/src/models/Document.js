import mongoose from 'mongoose';

const collaboratorSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    role: {
      type: String,
      enum: ['admin', 'editor', 'viewer'],
      required: true,
    },
    addedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const inviteLinkSchema = new mongoose.Schema(
  {
    token: {
      type: String,
      unique: true,
      sparse: true,
    },
    role: {
      type: String,
      enum: ['editor', 'viewer'],
      default: 'viewer',
    },
    enabled: {
      type: Boolean,
      default: false,
    },
  },
  { _id: false }
);

const documentSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      default: 'Untitled Document',
      trim: true,
      maxlength: [160, 'Title must be at most 160 characters'],
    },
    content: {
      type: String,
      default: '',
    },
    crdtState: {
      type: Buffer,
      default: null,
      select: false,
    },
    latestSnapshot: {
      type: Buffer,
      default: null,
      select: false,
    },
    docEpoch: {
      type: Number,
      default: 1,
      min: 1,
    },
    pendingUpdateCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    collaborators: {
      type: [collaboratorSchema],
      default: [],
    },
    inviteLink: {
      type: inviteLinkSchema,
      default: () => ({ role: 'viewer', enabled: false }),
    },
    lastEditedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    currentVersionNumber: {
      type: Number,
      default: 1,
      min: 1,
    },
  },
  {
    timestamps: true,
  }
);

documentSchema.index({ 'collaborators.user': 1 });
documentSchema.index({ updatedAt: -1 });

const Document = mongoose.model('Document', documentSchema);
export default Document;
