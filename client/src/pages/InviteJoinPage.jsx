import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { documentsApi, getErrorMessage } from '../services/api';

export default function InviteJoinPage() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;

    async function acceptInvite() {
      try {
        const data = await documentsApi.joinByInvite(token);
        if (cancelled) return;
        toast.success(`Joined "${data.title || 'Document'}" as ${data.role}`);
        navigate(`/documents/${data.documentId}`, { replace: true });
      } catch (err) {
        if (!cancelled) {
          setError(getErrorMessage(err, 'Invalid or expired invite link.'));
        }
      }
    }

    acceptInvite();
    return () => {
      cancelled = true;
    };
  }, [token, navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-lg">
        {error ? (
          <div className="space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-red-600">
              <AlertCircle className="h-6 w-6" />
            </div>
            <h1 className="text-lg font-semibold text-slate-900">Invite Link Unavailable</h1>
            <p className="text-sm text-slate-600">{error}</p>
            <Link
              to="/"
              className="inline-flex items-center justify-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
            >
              Back to Dashboard
            </Link>
          </div>
        ) : (
          <div className="space-y-3 py-4">
            <Loader2 className="mx-auto h-8 w-8 animate-spin text-indigo-600" />
            <h1 className="text-base font-semibold text-slate-900">Joining shared document...</h1>
            <p className="text-xs text-slate-500">Verifying your invite permissions.</p>
          </div>
        )}
      </div>
    </div>
  );
}
