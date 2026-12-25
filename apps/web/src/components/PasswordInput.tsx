import { useState, type InputHTMLAttributes } from 'react';
import { Ic } from './Icon';

/** Champ mot de passe avec un œil pour l'afficher ou le masquer (masqué par défaut). */
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);
  const text = shown ? 'Masquer le mot de passe' : 'Afficher le mot de passe';
  return (
    <span className="pw-field">
      <input {...props} type={shown ? 'text' : 'password'} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      {/* type="button" : ne valide pas le formulaire ; onMouseDown : le curseur reste dans le champ. */}
      <button type="button" className="pw-eye" onMouseDown={(e) => e.preventDefault()} onClick={() => setShown(!shown)} aria-label={text} aria-pressed={shown} title={text}>
        <Ic n={shown ? 'eye' : 'eyeOff'} />
      </button>
    </span>
  );
}
