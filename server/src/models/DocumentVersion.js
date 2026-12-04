import mongoose from 'mongoose';

const documentVersionSchema = new mongoose.Schema({
  document: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Document',
    required: true,
    index: true,
  },
  versionNumber: {
    type: Number,
    required: true,
    min: 1,
  },
  label: {
    type: String,
    trim: true,
    maxlength: [120, 'Version label must be at most 120 characters'],
    default: '',
  },
  type: {
    type: String,
    enum: ['auto', 'checkpoint', 'rollback', 'compaction'],
    default: 'auto',
  },
  title: {
    type: String,
    default: 'Untitled Document',
  },
  content: {
    type: String,
    default: '',
  },
  snapshot: {
    type: Buffer,
    default: null,
    select: false,
  },
  docEpoch: {
    type: Number,
    default: 1,
    min: 1,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

documentVersionSchema.index({ document: 1, versionNumber: -1 });

const DocumentVersion = mongoose.model('DocumentVersion', documentVersionSchema);
export default DocumentVersion;
