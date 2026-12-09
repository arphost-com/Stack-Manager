import { templateEnvironment } from '../utils/templateEnvironment.js';

export default function TemplateEnvironment({ template, open = false }) {
  const fields = templateEnvironment(template);
  if (!fields.length) return null;
  return (
    <details open={open || undefined} className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium text-gray-900">Environment settings ({fields.length})</summary>
      <div className="mt-2 max-h-80 overflow-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-gray-200 text-gray-700">
            <tr><th className="p-2" scope="col">Variable</th><th className="p-2" scope="col">Default or action</th></tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {fields.map(field => (
              <tr key={field.key}>
                <th scope="row" className="break-all p-2 align-top font-mono font-medium">{field.key}</th>
                <td className="break-words p-2">
                  <span className="font-medium">{field.setting}</span>
                  {field.help && <p className="mt-1 text-gray-700">{field.help}</p>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
