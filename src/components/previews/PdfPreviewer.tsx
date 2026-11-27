import React from 'react';
import { Download, FileText, Lock } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useNavigate, useLocation } from 'react-router-dom';

interface Props {
  resourceId: string;
  hasPdfFile: boolean;
  title: string;
  fileSize?: string;
  subjectName: string;
}

export const PdfPreviewer: React.FC<Props> = ({
  resourceId,
  hasPdfFile,
  title,
  fileSize,
  subjectName,
}) => {
  const { isAuthenticated, setRedirectAfterLogin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const filePath = `/api/v1/resources/${encodeURIComponent(resourceId)}/file`;

  const requireSignIn = () => {
    setRedirectAfterLogin(location.pathname);
    navigate(`/login?redirect=${encodeURIComponent(location.pathname)}`);
  };

  return (
    <div className="bg-neutral-900 rounded-2xl overflow-hidden shadow-xl border border-neutral-800 text-neutral-200">
      <div className="bg-neutral-800/90 px-4 py-3 border-b border-neutral-700/80 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="w-4 h-4 text-[#E6A02D] shrink-0" />
          <span className="font-medium text-white truncate max-w-[200px] sm:max-w-xs">{title}</span>
          {fileSize && <span className="text-neutral-400 shrink-0">{fileSize}</span>}
        </div>

        {isAuthenticated && hasPdfFile ? (
          <a
            href={`${filePath}?download=1`}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E6A02D] hover:bg-[#cf8e24] text-white font-semibold transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download PDF</span>
          </a>
        ) : (
          <button
            type="button"
            onClick={isAuthenticated ? undefined : requireSignIn}
            disabled={isAuthenticated}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E6A02D] disabled:bg-neutral-700 text-white font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            {isAuthenticated ? (
              <FileText className="w-3.5 h-3.5" />
            ) : (
              <Lock className="w-3.5 h-3.5" />
            )}
            <span>
              {isAuthenticated ? 'PDF unavailable' : 'Sign in to view and download'}
            </span>
          </button>
        )}
      </div>

      <div className="bg-neutral-950 min-h-[460px]">
        {!isAuthenticated ? (
          <div className="min-h-[460px] flex flex-col items-center justify-center gap-3 px-6 text-center">
            <Lock className="w-8 h-8 text-[#E6A02D]" />
            <h3 className="text-sm font-semibold text-white">Sign in to access this PDF</h3>
            <p className="max-w-md text-xs leading-relaxed text-neutral-400">
              Resource details are public. PDF preview and downloads are available to authenticated students.
            </p>
            <span className="text-xs text-neutral-500">{subjectName}</span>
          </div>
        ) : hasPdfFile ? (
          <iframe
            key={filePath}
            src={filePath}
            title={`${title} PDF preview`}
            className="w-full h-[70vh] min-h-[460px] border-0 bg-white"
          />
        ) : (
          <div className="min-h-[460px] flex flex-col items-center justify-center gap-3 px-6 text-center">
            <FileText className="w-8 h-8 text-neutral-500" />
            <h3 className="text-sm font-semibold text-white">PDF not available</h3>
            <p className="max-w-md text-xs leading-relaxed text-neutral-400">
              This resource does not currently have a stored PDF file.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
