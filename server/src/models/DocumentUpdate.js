import mongoose from 'mongoose';

const documentUpdateSchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: true,
      index: true,
    },
    epoch: {
      type: Number,
      default: 1,
      min: 1,
    },
    update: {
      type: Buffer,
      required: true,
    },
    updateCount: {
      type: Number,
      default: 1,
      min: 1,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'document_updates',
  }
);

documentUpdateSchema.index({ documentId: 1, epoch: 1, createdAt: 1 });

const DocumentUpdate = mongoose.model('DocumentUpdate', documentUpdateSchema);
export default DocumentUpdate;
