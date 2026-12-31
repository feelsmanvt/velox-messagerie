//! Icône des raccourcis Windows après un changement de logo.
//! Windows garde en cache l'icône d'un programme tant que son chemin ne change pas : après une mise
//! à jour, le bureau et la barre des tâches montrent encore l'ancienne. Zouplin écrit donc son icône
//! dans un fichier nommé d'après son contenu et y fait pointer ses propres raccourcis : un nouveau
//! logo donne un nouveau nom, que Windows est obligé de lire.

use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use windows::core::{Interface, Result, HSTRING};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READWRITE,
};
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, FOLDERID_Programs, FOLDERID_RoamingAppData, IShellLinkW, SHChangeNotify, SHGetKnownFolderPath, ShellLink, KF_FLAG_DEFAULT, SHCNE_ASSOCCHANGED,
    SHCNF_IDLIST,
};

const ICON: &[u8] = include_bytes!("../icons/icon.ico");

/// Au démarrage, sans bloquer l'ouverture. Toute erreur est sans conséquence : l'icône reste telle quelle.
pub fn refresh(data_dir: PathBuf) {
    std::thread::spawn(move || {
        let Ok(exe) = std::env::current_exe() else { return };
        let Ok(ico) = write_icon(&data_dir) else { return };
        unsafe {
            if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() {
                return;
            }
            let mut changed = false;
            for lnk in shortcuts() {
                changed |= repoint(&lnk, &exe, &ico).unwrap_or(false);
            }
            if changed {
                SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
            }
            CoUninitialize();
        }
    });
}

/// `velox-<empreinte>.ico` dans les données locales de Zouplin, écrit une seule fois.
fn write_icon(dir: &Path) -> std::io::Result<PathBuf> {
    let hash: String = Sha256::digest(ICON).iter().take(6).map(|b| format!("{b:02x}")).collect();
    let path = dir.join(format!("velox-{hash}.ico"));
    if std::fs::metadata(&path).map_or(true, |m| m.len() != ICON.len() as u64) {
        std::fs::create_dir_all(dir)?;
        std::fs::write(&path, ICON)?;
    }
    Ok(path)
}

/// Bureau, menu Démarrer et raccourcis épinglés de l'utilisateur.
unsafe fn shortcuts() -> Vec<PathBuf> {
    let folder = |id| unsafe {
        let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const _));
        s.map(PathBuf::from)
    };
    let mut out = Vec::new();
    for dir in [folder(&FOLDERID_Desktop), folder(&FOLDERID_Programs)].into_iter().flatten() {
        out.push(dir.join("Zouplin.lnk"));
        out.push(dir.join("Zouplin").join("Zouplin.lnk"));
    }
    if let Some(d) = folder(&FOLDERID_RoamingAppData) {
        out.push(d.join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Zouplin.lnk"));
    }
    out.retain(|p| p.is_file());
    out
}

/// Change l'icône du raccourci s'il ouvre bien ce programme. `false` : rien à faire.
unsafe fn repoint(lnk: &Path, exe: &Path, ico: &Path) -> Result<bool> {
    let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
    let file: IPersistFile = link.cast()?;
    file.Load(&HSTRING::from(lnk), STGM_READWRITE)?;
    let text = |b: &[u16]| String::from_utf16_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())]);
    let same = |a: &str, b: &Path| a.eq_ignore_ascii_case(&b.to_string_lossy());

    let mut buf = [0u16; 1024];
    link.GetPath(&mut buf, std::ptr::null_mut(), 0)?;
    if !same(&text(&buf), exe) {
        return Ok(false);
    }
    let (mut buf, mut index) = ([0u16; 1024], 0);
    link.GetIconLocation(&mut buf, &mut index)?;
    if index == 0 && same(&text(&buf), ico) {
        return Ok(false);
    }
    link.SetIconLocation(&HSTRING::from(ico), 0)?;
    file.Save(&HSTRING::from(lnk), true)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repoints_only_our_shortcut() {
        let dir = std::env::temp_dir().join(format!("velox-icone-{}", std::process::id()));
        let exe = std::env::current_exe().unwrap();
        let ico = write_icon(&dir).unwrap();
        assert_eq!(std::fs::read(&ico).unwrap(), ICON);
        let lnk = dir.join("Zouplin.lnk");
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).unwrap();
            {
                let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
                link.SetPath(&HSTRING::from(exe.as_path())).unwrap();
                link.cast::<IPersistFile>().unwrap().Save(&HSTRING::from(lnk.as_path()), true).unwrap();
            }
            // Raccourci d'un autre programme : intact.
            assert!(!repoint(&lnk, Path::new(r"C:\autre\programme.exe"), &ico).unwrap());
            // Le nôtre : modifié une fois, puis plus rien à faire.
            assert!(repoint(&lnk, &exe, &ico).unwrap());
            assert!(!repoint(&lnk, &exe, &ico).unwrap());
            CoUninitialize();
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
