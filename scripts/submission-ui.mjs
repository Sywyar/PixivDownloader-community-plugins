import { setImmediate } from 'node:timers/promises';
import * as prompts from './vendor/clack-prompts.mjs';
import { additions, errors, optionNames } from './submission-messages.mjs';
import { visible, formatMetadata, previewMetadata, optionText } from './submission-presentation.mjs';
import { toolDetails } from './tool-process.mjs';
import { localFailureCode } from './submission-errors.mjs';
import { contentMessages } from './submission-content-messages.mjs';
export const locales = ['zh-CN', 'en-US', 'zh-Hant', 'ja-JP', 'ko-KR'];

// 向导独立运行；文本按操作字段提供，不根据投稿 schema 生成表单。
const messages = {
    ...contentMessages,
    language: ['选择语言', 'Choose a language', '選擇語言', '言語を選択', '언어 선택'],
    navigation: ['↑/↓ 移动 · Enter 确认 · Esc 取消', '↑/↓ Move · Enter Select · Esc Cancel', '↑/↓ 移動 · Enter 確認 · Esc 取消', '↑/↓ 移動 · Enter 決定 · Esc キャンセル', '↑/↓ 이동 · Enter 선택 · Esc 취소'],
    multiNavigation: ['↑/↓ 移动 · 空格勾选 · Enter 确认 · Esc 取消', '↑/↓ Move · Space Toggle · Enter Confirm · Esc Cancel', '↑/↓ 移動 · 空白鍵勾選 · Enter 確認 · Esc 取消', '↑/↓ 移動 · Space 選択切替 · Enter 決定 · Esc キャンセル', '↑/↓ 이동 · Space 선택 전환 · Enter 확인 · Esc 취소'],
    title: ['PixivDownloader 社区投稿', 'PixivDownloader community submission', 'PixivDownloader 社群投稿', 'PixivDownloader コミュニティ投稿', 'PixivDownloader 커뮤니티 제출'],
    required: ['请填写此项', 'Enter a value', '請填寫此項', '値を入力してください', '값을 입력하세요'],
    invalid: ['请检查输入', 'Check this value', '請檢查輸入', '入力を確認してください', '입력값을 확인하세요'],
    terminalRequired: ['请在交互式终端中运行向导', 'Run the wizard in an interactive terminal', '請在互動式終端機中執行精靈', '対話型ターミナルで実行してください', '대화형 터미널에서 실행하세요'],
    preparing: ['准备固定投稿工具', 'Prepare pinned submission tools', '準備固定投稿工具', '固定された投稿ツールを準備', '고정된 제출 도구 준비'],
    loading: ['读取 GitHub 身份与社区状态', 'Read GitHub identity and community state', '讀取 GitHub 身分與社群狀態', 'GitHub の本人情報とコミュニティの状態を取得', 'GitHub 계정 및 커뮤니티 상태 조회'],
    model: ['查询工程模型', 'Query the project model', '查詢工程模型', 'プロジェクトモデルを照会', '프로젝트 모델 조회'],
    inspecting: ['检查安装包', 'Inspect the installation package', '檢查安裝套件', 'インストールパッケージを検査', '설치 패키지 검사'],
    downloading: ['下载并核对文件摘要', 'Download and verify file digests', '下載並核對檔案摘要', 'ファイルをダウンロードしてダイジェストを検証', '파일 다운로드 및 다이제스트 검증'],
    validating: ['验证投稿内容', 'Validate the submission', '驗證投稿內容', '投稿内容を検証', '제출 내용 검증'],
    rechecking: ['复核身份、源码和安装包', 'Recheck identity, source and package', '複核身分、原始碼及安裝套件', '本人情報・ソース・パッケージを再確認', '계정, 소스 및 패키지 재확인'],
    writing: ['创建提交并准备 PR', 'Create the commit and prepare the PR', '建立提交並準備 PR', 'コミットを作成して PR を準備', '커밋 생성 및 PR 준비'],
    done: ['完成', 'Done', '完成', '完了', '완료'],
    submissionSummary: ['提交摘要', 'Submission summary', '提交摘要', '投稿の概要', '제출 요약'],
    files: ['文件', 'Files', '檔案', 'ファイル', '파일'],
    none: ['未选择', 'None selected', '未選擇', '未選択', '선택 없음'],
    details: ['完整提交预览', 'Complete submission preview', '完整提交預覽', '投稿の完全なプレビュー', '전체 제출 미리 보기'],
    CREATE_FORK: ['创建社区仓库 fork', 'Create a community repository fork', '建立社群儲存庫 fork', 'コミュニティリポジトリを fork', '커뮤니티 저장소 fork 생성'],
    CREATE_COMMIT: ['创建 Git 提交', 'Create a Git commit', '建立 Git 提交', 'Git コミットを作成', 'Git 커밋 생성'],
    PUSH_BRANCH: ['推送投稿分支', 'Push the submission branch', '推送投稿分支', '投稿ブランチを push', '제출 브랜치 push'],
    CREATE_READY_PR: ['创建待审核 PR', 'Create a PR ready for review', '建立待審核 PR', 'レビュー待ちの PR を作成', '검토할 PR 생성'],
    demo: ['交互体验：示例数据，不访问 GitHub、不签名、不写入文件', 'Interaction preview: sample data, no GitHub access, signing or file writes', '互動體驗：範例資料，不存取 GitHub、不簽名、不寫入檔案', '操作プレビュー：サンプルデータを使用し、GitHub へのアクセス・署名・ファイル書き込みは行いません', '대화형 미리 보기: 예시 데이터 사용, GitHub 접근·서명·파일 쓰기 없음'],
    demoFinished: ['体验结束，未执行提交', 'Preview finished; no submission was made', '體驗結束，未執行提交', 'プレビューが終了しました。投稿は行われていません', '미리 보기 완료. 제출하지 않았습니다'],
    confirm: ['是否确认上述操作？', 'Confirm the operation above?', '是否確認上述操作？', '上記の操作を実行しますか？', '위 작업을 확인하고 진행할까요?'],
    confirmAction: ['确认并继续', 'Confirm and continue', '確認並繼續', '確認して続行', '확인하고 계속'],
    cancelAction: ['取消', 'Cancel', '取消', 'キャンセル', '취소'],
    provideProof: ['使用当前私钥在本机生成证明（推荐）', 'Generate proof locally with the current private key (recommended)', '使用目前私鑰在本機產生證明（建議）', '現在の秘密鍵でローカルに証明を生成（推奨）', '현재 개인 키로 로컬에서 증명 생성 (권장)'],
    skipProof: ['不提供密钥证明，申请人工审核', 'Continue without key proof and request human review', '不提供金鑰證明，申請人工審核', '鍵の証明を提供せず、審査を申請', '키 증명 없이 수동 검토 요청'],
    operation: ['社区操作', 'Community operation', '社群操作', 'コミュニティ操作', '커뮤니티 작업'],
    revise: ['修订现有投稿', 'Revise an existing submission', '修訂現有投稿', '既存の投稿を修正', '기존 제출 수정'],
    pendingVersionFound: ['找到你正在审核的投稿', 'Your submission is under review', '找到你正在審核的投稿', '審査中の投稿が見つかりました', '검토 중인 제출을 찾았습니다'],
    pendingAction: ['如何处理原投稿？', 'What would you like to do with this PR?', '如何處理原投稿？', 'この PR をどうしますか？', '기존 PR을 어떻게 처리할까요?'],
    viewPending: ['查看原 PR', 'View the original PR', '查看原 PR', '既存の PR を表示', '기존 PR 보기'],
    keepFullChangelog: ['保留原投稿的完整 CHANGELOG？', 'Keep the previously submitted full CHANGELOG?', '保留原投稿的完整 CHANGELOG？', '投稿済みの完全な CHANGELOG を保持しますか？', '기존에 제출한 전체 CHANGELOG를 유지할까요?'],
    keepContent: ['保留原投稿的文档及附件', 'Keep the submitted documents and attachments', '保留原投稿的文件及附件', '投稿済みの文書と添付を保持', '기존 문서와 첨부 파일 유지'],
    sourceFormUpdated: ['本地源码提交已变化，请按当前候选重新核对表单。', 'The local source commit changed. Review the form for the current candidate.', '本機原始碼提交已變更，請核對目前候選。', 'ソースが更新されました。現在の候補を確認してください。', '소스 커밋이 변경되었습니다. 현재 후보를 확인하세요.'],
    PUSH_REVISION: ['快进推送至原 PR，等待维护者重新审核', 'Fast-forward the original PR for a new review', '快進推送至原 PR，等待重新審核', '元の PR を早送りして再審査', '기존 PR에 빨리 감기로 푸시하고 재검토 요청'],
    revision: ['原投稿', 'Original submission', '原投稿', '元の投稿', '기존 제출'],
    prNumber: ['PR 编号', 'PR number', 'PR 編號', 'PR 番号', 'PR 번호'],
    revisedFiles: ['相对原 head 的文件变更', 'File changes from the original head', '相對原 head 的檔案變更', '元の head からのファイル変更', '기존 head 대비 파일 변경 사항'],
    revisedFields: ['投稿内容变更', 'Submission changes', '投稿內容變更', '投稿内容の変更', '제출 내용 변경 사항'],
    revisionPreview: ['确认将这些变更推送到上述 PR？', 'Push these changes to the PR shown above?', '確認將這些變更推送至上述 PR？', '表示された PR に変更を push しますか？', '위 PR에 변경 사항을 푸시할까요?'],
    publish: ['发布或更新插件', 'Publish or update a plugin', '發布或更新外掛', 'プラグインの公開・更新', '플러그인 게시 또는 업데이트'],
    YANK: ['隐藏版本（YANK）', 'Hide a version (YANK)', '隱藏版本（YANK）', 'バージョンを非表示（YANK）', '버전 숨기기 (YANK)'],
    UNYANK: ['恢复隐藏版本（UNYANK）', 'Restore a hidden version (UNYANK)', '復原隱藏版本（UNYANK）', '非表示を解除（UNYANK）', '숨긴 버전 복원 (UNYANK)'],
    REVOKE: ['撤销版本并阻止安装、启动（REVOKE）', 'Revoke a version and block installation and startup (REVOKE)', '撤銷版本並阻止安裝、啟動（REVOKE）', 'バージョンを失効し、インストール・起動を禁止（REVOKE）', '버전 철회 및 설치·시작 차단 (REVOKE)'],
    transfer: ['申请接收或确认插件所有权转移', 'Request or confirm a plugin ownership transfer', '申請接收或確認外掛所有權移轉', 'プラグイン所有権の受取申請・確認', '플러그인 소유권 인수 요청 또는 확인'],
    project: ['选择插件工程', 'Select the plugin project', '選擇外掛工程', 'プラグインプロジェクトを選択', '플러그인 프로젝트 선택'],
    profile: ['选择构建工具', 'Select the build tool', '選擇建置工具', 'ビルドツールを選択', '빌드 도구 선택'],
    trust: ['模型查询会执行当前工程的 Maven/Gradle/sbt 配置和插件，拥有当前用户的本地权限。仅在信任该工程时确认。', 'Model queries execute this project’s Maven/Gradle/sbt configuration and plugins with your local user permissions. Confirm only if you trust this project.', '模型查詢會執行此工程的 Maven/Gradle/sbt 設定與外掛，擁有目前使用者的本機權限。僅在信任此工程時確認。', 'モデルの照会は現在のユーザー権限で Maven/Gradle/sbt の設定やプラグインを実行します。このプロジェクトを信頼する場合のみ確認してください。', '모델 조회는 현재 사용자 권한으로 프로젝트의 Maven/Gradle/sbt 설정과 플러그인을 실행합니다. 신뢰하는 프로젝트만 확인하세요.'],
    artifact: ['选择最终安装包', 'Select the final installation package', '選擇最終安裝套件', '最終インストールパッケージを選択', '최종 설치 패키지 선택'],
    risk: ['核对从最终包读取的执行模式和能力声明。需要修改时请取消并修改源码；此处不能编辑声明。', 'Review the execution mode and capability declaration read from the final package. Cancel and edit the source if they need changes.', '核對最終套件的執行模式與能力宣告；需要修改時請取消並修改原始碼。', '最終パッケージから読み取った実行モードと能力宣言を確認してください。変更する場合はキャンセルし、ソースを修正してください。', '최종 패키지에서 읽은 실행 모드와 기능 선언을 확인하세요. 변경이 필요하면 취소하고 소스를 수정하세요.'],
    rebuildPackage: ['请修改源码、提交并重新构建和签名，再运行向导。', 'Edit and commit the source, rebuild and sign, then run the wizard again.', '請修改原始碼、提交並重新建置及簽名，再執行精靈。', 'ソースを修正してコミットし、再ビルド・署名後に再実行してください。', '소스를 수정하고 커밋한 뒤 다시 빌드 및 서명하고 마법사를 실행하세요.'],
    publisher: ['发布者标识 publisherId', 'Publisher identifier publisherId', '發布者識別碼 publisherId', '発行者識別子 publisherId', '게시자 식별자 publisherId'],
    display: ['发布者显示名称', 'Publisher display name', '發布者顯示名稱', '発行者の表示名', '게시자 표시 이름'],
    owner: ['发布主体', 'Publisher account', '發布主體', '発行アカウント', '게시 계정'],
    personal: ['当前个人账号', 'Current personal account', '目前個人帳號', '現在の個人アカウント', '현재 개인 계정'],
    organization: ['当前账号加入的组织', 'An organization you belong to', '目前帳號加入的組織', '所属する組織', '가입한 조직'],
    representation: ['确认您有权代表此组织发布和管理该插件；组织代表权仍需受保护审核。', 'Confirm that you may publish and manage this plugin for this organization. Protected review must still verify your authority.', '確認您有權代表此組織發布及管理外掛；代表權仍需受保護審核。', 'この組織を代表して公開・管理する権限を確認してください。権限は保護された審査でも確認されます。', '이 조직을 대표하여 플러그인을 게시하고 관리할 권한을 확인하세요. 보호된 검토에서도 권한을 확인합니다.'],
    release: ['选择公开 Release', 'Select a public Release', '選擇公開 Release', '公開 Release を選択', '공개 Release 선택'],
    packageUrl: ['插件包公开 HTTPS 地址', 'Public HTTPS package URL', '外掛套件公開 HTTPS 位址', 'パッケージの公開 HTTPS URL', '패키지 공개 HTTPS 주소'],
    asset: ['选择 Release 附件', 'Select a Release asset', '選擇 Release 附件', 'Release の添付ファイルを選択', 'Release 첨부 파일 선택'],
    publicKey: ['配套 public-key.pem 路径', 'Matching public-key.pem path', '配套 public-key.pem 路徑', '対応する public-key.pem のパス', '대응하는 public-key.pem 경로'],
    privateKey: ['private-key.pem 路径（源码仓库及临时目录之外）', 'private-key.pem path (outside source repositories and temporary directories)', 'private-key.pem 路徑（原始碼儲存庫及暫存目錄之外）', 'private-key.pem のパス（ソースリポジトリ・一時ディレクトリの外）', 'private-key.pem 경로 (소스 저장소와 임시 디렉터리 외부)'],
    keyDirectory: ['新密钥目录（源码仓库及临时目录之外）', 'New key directory (outside source repositories and temporary directories)', '新金鑰目錄（原始碼儲存庫及暫存目錄之外）', '新しい鍵ディレクトリ（ソースリポジトリ・一時ディレクトリの外）', '새 키 디렉터리 (소스 저장소와 임시 디렉터리 외부)'],
    keyId: ['公钥标识 keyId', 'Public key identifier keyId', '公鑰識別碼 keyId', '公開鍵の識別子 keyId', '공개 키 식별자 keyId'],
    keyAction: ['密钥选择', 'Key selection', '金鑰選擇', '鍵の選択', '키 선택'],
    existingKey: ['使用现有密钥', 'Use an existing key', '使用既有金鑰', '既存の鍵を使用', '기존 키 사용'],
    generateKey: ['初始化新密钥并备份私钥与配套公钥', 'Generate a new key; back up both private and public files', '初始化新金鑰並備份私鑰與配套公鑰', '新しい鍵を生成し、秘密鍵と公開鍵をバックアップ', '새 키 생성 후 개인 키와 공개 키 모두 백업'],
    reason: ['选择原因', 'Select a reason', '選擇原因', '理由を選択', '사유 선택'],
    explanation: ['说明', 'Explanation', '說明', '説明', '설명'],
    plugin: ['选择已登记插件', 'Select a registered plugin', '選擇已登記外掛', '登録済みプラグインを選択', '등록된 플러그인 선택'],
    version: ['选择已发布版本', 'Select a published version', '選擇已發布版本', '公開済みバージョンを選択', '게시된 버전 선택'],
    proofMethod: ['当前活动密钥的证明方式', 'Proof using the current active key', '目前有效金鑰的證明方式', '現在の有効な鍵による証明方法', '현재 활성 키의 증명 방법'],
    license: ['确认 SPDX 许可证表达式', 'Confirm the SPDX license expression', '確認 SPDX 授權條款表達式', 'SPDX ライセンス式を確認', 'SPDX 라이선스 표현식 확인'],
    licenseFiles: ['许可证文件路径，相对 Git 根目录，多个路径用逗号分隔', 'License file paths relative to the Git root, separated by commas', '授權條款檔案路徑，相對 Git 根目錄，以逗號分隔', 'Git ルートからのライセンスファイルの相対パス（カンマ区切り）', 'Git 루트 기준 라이선스 파일 경로 (쉼표로 구분)'],
    licenseTemplate: ['选择要创建的许可证文本', 'Select a license text to create', '選擇要建立的授權條款文字', '作成するライセンス本文を選択', '생성할 라이선스 본문 선택'],
    year: ['版权年份', 'Copyright year', '版權年份', '著作権表示の年', '저작권 연도'],
    copyright: ['版权所有者（请确认真实权利人）', 'Copyright holder (confirm the actual rights holder)', '著作權人（請確認實際權利人）', '著作権者（実際の権利者を確認）', '저작권자 (실제 권리자 확인)'],
    rebuild: ['请提交许可证变更，重新构建并签名后再次运行向导。', 'Commit the license change, rebuild and sign, then run the wizard again.', '請提交授權條款變更，重新建置並簽名後再次執行精靈。', 'ライセンスの変更をコミットし、再ビルド・署名後にウィザードを実行してください。', '라이선스 변경을 커밋하고 다시 빌드 및 서명한 뒤 실행하세요.'],
    locale: ['市场文案默认语言标签', 'Default language tag for market text', '市集文字預設語言標籤', 'マーケット表示の既定言語タグ', '마켓 문구 기본 언어 태그'],
    name: ['插件显示名称', 'Plugin display name', '外掛顯示名稱', 'プラグインの表示名', '플러그인 표시 이름'],
    summary: ['插件简介', 'Plugin summary', '外掛簡介', 'プラグインの概要', '플러그인 요약'],
    description: ['详细说明（可留空）', 'Description (optional)', '詳細說明（可留空）', '詳細説明（任意）', '상세 설명 (선택 사항)'],
    category: ['选择分类', 'Select a category', '選擇分類', 'カテゴリを選択', '분류 선택'],
    tags: ['选择标签（可不选）', 'Select tags (optional)', '選擇標籤（可不選）', 'タグを選択（任意）', '태그 선택 (선택 사항)'],
    icon: ['图标文件路径（可留空）', 'Icon file path (optional)', '圖示檔案路徑（可留空）', 'アイコンファイルのパス（任意）', '아이콘 파일 경로 (선택 사항)'],
    screenshots: ['截图文件路径，逗号分隔（可留空）', 'Screenshot paths, separated by commas (optional)', '截圖檔案路徑，以逗號分隔（可留空）', 'スクリーンショットのパス（カンマ区切り、任意）', '스크린샷 경로, 쉼표 구분 (선택 사항)'],
    alt: ['图片替代文本', 'Image alternative text', '圖片替代文字', '画像の代替テキスト', '이미지 대체 텍스트'],
    transferAction: ['选择所有权转移操作', 'Choose an ownership transfer action', '選擇所有權移轉操作', '所有権の移管操作を選択', '소유권 이전 작업 선택'],
    proposal: ['选择待您确认的转移申请', 'Select a transfer request awaiting your confirmation', '選擇待您確認的移轉申請', '確認待ちの移管申請を選択', '내 확인을 기다리는 이전 요청 선택'],
    transferConfirmFrom: ["我是原所有者：同意或拒绝申请","I am the current owner: approve or reject a request","我是原擁有者：同意或拒絕申請","現在の所有者として申請を承認・拒否","현재 소유자: 요청 승인 또는 거절"],
    transferDecision: ["如何处理这份申请？","How should this request be handled?","如何處理這份申請？","この申請をどう扱いますか？","이 요청을 어떻게 처리할까요?"],
    transferApprove: ['同意转出', 'Approve the transfer', '同意轉出', '移管に同意', '이전에 동의'],
    transferReject: ["拒绝并请求关闭申请","Reject and request closure","拒絕並請求關閉申請","拒否して申請の終了を依頼","거절하고 요청 닫기 신청"],
    transferReview: ["确认向原申请 PR 提交此决定？","Submit this decision on the original PR?","確認向原申請 PR 提交此決定？","元の PR にこの判断を送信しますか？","원래 PR에 이 결정을 제출할까요?"],
    newProposal: ['我是接收方：申请接收插件', 'I am the recipient: request plugin ownership', '我是接收方：申請接收外掛', '受取側としてプラグインを申請', '받는 사람: 플러그인 인수 요청'],
    mode: ['选择转移方式', 'Select the transfer mode', '選擇轉移方式', '移転モードを選択', '이전 방식 선택'],
    evidence: ['恢复证据文件路径，逗号分隔', 'Recovery evidence file paths, separated by commas', '復原證據檔案路徑，以逗號分隔', '復旧の証拠ファイルのパス（カンマ区切り）', '복구 증거 파일 경로, 쉼표 구분'],
    preview: ['核对完整预览；确认后创建提交、普通推送并创建 Ready PR。', 'Review the complete preview. Confirmation creates a commit, pushes normally and opens a Ready PR.', '核對完整預覽；確認後建立提交、一般推送及 Ready PR。', 'プレビュー全体を確認してください。確認後にコミット、通常の push、Ready PR の作成を行います。', '전체 미리 보기를 확인하세요. 확인하면 커밋, 일반 push 및 Ready PR을 생성합니다.'],
    cancelled: ['已取消', 'Cancelled', '已取消', 'キャンセルしました', '취소됨'],
    cleanupFailed: ['临时工作目录清理失败，操作结果保持有效；请关闭占用程序后删除此目录。', 'Temporary workspace cleanup failed. The operation result is still valid; close programs using this folder, then delete it.', '暫存工作目錄清理失敗，操作結果仍有效；請關閉占用程式後刪除此目錄。', '一時フォルダーを削除できませんでした。操作結果は有効です。使用中のプログラムを閉じてから削除してください。', '임시 폴더를 삭제하지 못했습니다. 작업 결과는 유효합니다. 폴더를 사용 중인 프로그램을 닫고 삭제하세요.'],
    revised: ['已更新原 PR，请查看新提交的检查和审核意见。', 'The PR has been updated. Follow checks and reviews on the new commit.', '已更新原 PR，請查看新提交的檢查及審核意見。', '元の PR を更新しました。新しいコミットのチェックとレビューを確認してください。', '기존 PR을 업데이트했습니다. 새 커밋의 검사와 검토 의견을 확인하세요.'],
    submitted: ['PR 已创建，请在 PR 页面查看检查和处理进度。', 'The PR is ready. Follow checks and processing on its page.', 'PR 已建立，請在 PR 頁面查看檢查及處理進度。', 'PR を作成しました。PR ページでチェックと処理の進捗を確認できます。', 'PR을 만들었습니다. PR 페이지에서 검사 및 처리 진행 상황을 확인하세요.'],
    failed: ['向导已停止，请按具体错误说明处理后重试。', 'The wizard stopped. Follow the guidance for the specific error before retrying.', '精靈已停止，請依具體錯誤說明處理後重試。', 'ウィザードを停止しました。エラーの説明に従って対処してから再実行してください。', '마법사가 중지되었습니다. 구체적인 오류 안내에 따라 조치한 뒤 다시 시도하세요.'],
    downloadFailed: ['下载未完成，请按具体错误说明处理。', 'Download did not complete. Follow the guidance for the specific error.', '下載未完成，請依具體錯誤說明處理。', 'ダウンロードが完了しませんでした。エラーの説明に従って対処してください。', '다운로드가 완료되지 않았습니다. 구체적인 오류 안내에 따라 조치하세요.'],
};

export function failureCode(error) {
    return /^[A-Z][A-Z0-9_]+$/u.test(error.message) ? error.message
        : /(?:Exception|Error): ([A-Z][A-Z0-9_]+)(?:[\s:]|$)/u.exec(String(error.stderr ?? ''))?.[1]
        ?? localFailureCode(error)
        ?? (error instanceof SyntaxError ? 'LOCAL_DATA_INVALID' : undefined)
        ?? 'SUBMISSION_FAILED';
}

export const failureDetails = error => ({ ...toolDetails(error),
    ...(Object.hasOwn(additions, error.failureStep) || Object.hasOwn(messages, error.failureStep)
        ? { failureStep: error.failureStep } : {}) });

export const localizedText = (locale, key) => (key.startsWith('option.') ? optionNames[key.slice(7)]
    : additions[key] ?? messages[key])?.[Math.max(0, locales.indexOf(locale))] ?? key;

export async function terminal(input = process.stdin, output = process.stdout, options = {}) {
    const common = { input, output };
    let index = locales.includes(options.resumeLocale) ? locales.indexOf(options.resumeLocale) : 1;
    let resume = false;
    let navigationEnabled = false;
    const text = key => localizedText(locales[index], key);
    const errorText = error => {
        const code = failureCode(error);
        const details = formatMetadata(failureDetails(error), text);
        return (errors[code]?.[index] ?? text('invalid')) + (code ? ` (${code})` : '') + (details ? '\n' + details : '');
    };
    if (!input.isTTY || !output.isTTY || process.env.TERM === 'dumb') {
        prompts.log.error(text('terminalRequired'), common);
        throw new Error('INTERACTIVE_TERMINAL_REQUIRED');
    }
    // 会话统一持有逐键模式；组件之间短暂恢复行模式会让 Windows 的在途读取等待回车。
    const setRawMode = input.setRawMode;
    const wasRaw = Boolean(input.isRaw);
    input.setRawMode(true);
    input.setRawMode = function (enabled) { return enabled ? setRawMode.call(this, true) : this; };
    let closed = false;
    const controller = new AbortController();
    common.signal = controller.signal;
    const end = () => controller.abort();
    input.once('end', end);
    const say = (key, value) => {
        if (value !== undefined) {
            prompts.log.info(text(key), common);
            if (value.code && errors[value.code]) prompts.log.error(errors[value.code][index], common);
            prompts.note(formatMetadata(value, text), '', common);
        }
        if (['submitted', 'withdrawn', 'requestPending', 'requestApplied', 'versionACTIVE', 'versionYANKED', 'versionREVOKED', 'cancelled', 'saved', 'failed', 'downloadFailed', 'rebuild', 'rebuildPackage', 'demoFinished'].includes(key)) {
            (['cancelled', 'failed', 'downloadFailed'].includes(key) ? prompts.cancel : prompts.outro)(text(key), common);
        } else if (value === undefined) prompts.log.info(text(key), common);
    };
    const checked = value => {
        if (prompts.isCancel(value)) throw new Error('CANCELLED');
        return value;
    };
    // 每道问题独立订阅取消，已完成的问题不再响应会话关闭。
    const prompt = async (render, options) => {
        if (controller.signal.aborted) throw new Error('CANCELLED');
        const active = new AbortController();
        let navigation;
        const keypress = (_character, key) => {
            if (navigationEnabled && key?.ctrl && ['b', 's'].includes(key.name)
                && (key.name !== 'b' || options.navigationBack !== false)) {
                navigation = key.name === 'b' ? 'WIZARD_BACK' : 'WIZARD_SAVE';
                active.abort();
            }
        };
        const abort = () => active.abort();
        controller.signal.addEventListener('abort', abort, { once: true });
        input.prependListener('keypress', keypress);
        try {
            const value = await render({ ...common, ...options, signal: active.signal });
            if (navigation) throw new Error(navigation);
            return checked(value);
        } finally { controller.signal.removeEventListener('abort', abort); input.off('keypress', keypress); }
    };
    const ask = async (key, fallback = '', validate) => {
        const actual = value => value?.trim() === visible(fallback) ? fallback : value?.trim() ?? '';
        const value = await prompt(prompts.text, {
            message: text(key) + '\n│  ' + text('formNavigation'), initialValue: visible(fallback),
            validate: async value => {
                const candidate = actual(value);
                if (!candidate && !['description', 'icon', 'screenshots', 'homepage', 'linkUrl'].includes(key)) return text('required');
                if (['name', 'summary', 'display'].includes(key) && messages[key].includes(candidate)) return errors.FIELD_PLACEHOLDER[index];
                try { await validate?.(candidate); } catch (error) { return errorText(error); }
            },
        });
        return actual(value);
    };
    const select = async (key, options, label = value => optionText(value, text), initialValue, { back = true } = {}) => {
        if (!options.length) {
            say('operationUnavailable', { code: 'NO_SELECTABLE_VALUES', field: text(key) });
            throw new Error('WIZARD_MENU');
        }
        prompts.SELECT_INSTRUCTIONS.splice(0, prompts.SELECT_INSTRUCTIONS.length, text('navigation') + ' · ' + text(back ? 'formNavigation' : 'saveNavigation'));
        const selected = await prompt(prompts.select, {
            navigationBack: back,
            message: text(key),
            initialValue: Math.max(0, options.indexOf(initialValue)),
            options: options.map((value, i) => ({ value: i, label: visible(label(value)) })),
        });
        return options[selected];
    };
    const multiline = async (key, fallback = '', validate) => prompt(prompts.multiline, {
        message: text(key) + '\n│  ' + text('multilineNavigation'), initialValue: fallback,
        showSubmit: true, submitLabel: text('confirmAction'),
        validate: async value => {
            if (!value?.trim()) return text('required');
            try { await validate?.(value); } catch (error) { return errorText(error); }
        },
    });
    const multiselect = async (key, options, initialValues = []) => {
        prompts.MULTISELECT_INSTRUCTIONS.splice(0, prompts.MULTISELECT_INSTRUCTIONS.length, text('multiNavigation') + ' · ' + text('formNavigation'));
        const selected = await prompt(prompts.multiselect, {
            message: text(key),
            required: false, emptyLabel: text('none'), initialValues: options.flatMap((value, i) => initialValues.includes(value) ? [i] : []),
            options: options.map((value, i) => ({ value: i, label: visible(optionText(value, text)) })),
        });
        return selected.map(i => options[i]);
    };
    const confirm = async (key, value) => {
        if (key === 'preview' && value?.files) {
            prompts.note([
                visible(value.title), visible(value.repository),
                visible(value.actor.login) + ' → ' + visible(value.fork.name),
                ...(value.revision ? [visible(value.revision.url), visible(value.revision.head)] : []),
                visible(value.branch), `${text('files')}: ${value.files.length}`,
                ...value.actions.map(action => text(action)),
            ].join('\n'), text('submissionSummary'), common);
            if (!await select('confirmSummary', [false, true], accepted => text(accepted ? 'confirmAction' : 'cancelAction'))) return false;
            prompts.note(formatMetadata(previewMetadata(value), text), text('details'), common);
            say(value.revision ? 'revisionPreview' : key);
        } else if (key === 'contentPreview') {
            const { contentText, ...metadata } = value;
            say(key, metadata);
            prompts.note(String(contentText).split(/\r?\n/u).map(line => visible(line)).join('\n'), text('contentPreview'), common);
        } else say(key, value);
        // 默认拒绝；必须主动切换选项并回车，普通输入与连续回车不会授权操作。
        for (;;) {
            const answer = await select('confirm', key === 'preview' ? [false, true, 'details'] : [false, true],
                accepted => text(accepted === 'details' ? 'technicalDetails' : accepted ? 'confirmAction'
                    : ['deleteRequestBranch', 'retryBranchCleanup'].includes(key) ? 'keepBranch' : 'cancelAction'));
            if (answer !== 'details') return answer;
            prompts.note(visible(JSON.stringify(value, null, 2)).replaceAll('\\u000a', '\n'), text('technicalDetails'), common);
        }
    };
    const password = async (key = 'password', validate) => prompt(prompts.password, {
        message: text(key) + '\n│  ' + text('formNavigation'), validate: async value => {
            if (!value) return text('required');
            try { await validate?.(value); } catch (error) { return errorText(error); }
        },
    });
    const activity = (key, detail, transient = true) => {
        const loading = prompts.spinner({ ...common, withGuide: !transient,
            cancelMessage: text('cancelled'), errorMessage: text('failed'), onCancel: end });
        loading.start(text(key) + (detail ? ' · ' + visible(detail) : ''));
        return loading;
    };
    const task = async (key, work) => {
        let loading = activity(key, undefined, false);
        const update = (step, detail) => loading?.message(text(key) + ' · ' + text(step) + (detail ? ' · ' + visible(detail) : ''));
        update.pause = () => { loading?.clear(); loading = null; };
        update.resume = () => { loading ??= activity(key, undefined, false); };
        try {
            await setImmediate();
            if (controller.signal.aborted) throw new Error('CANCELLED');
            const result = await work(update);
            if (controller.signal.aborted) throw new Error('CANCELLED');
            loading?.stop(text(key) + ' · ' + text('done'));
            return result;
        } catch (error) {
            error.failureStep ??= key;
            if (loading) (error.message === 'CANCELLED' ? loading.cancel : loading.error)(text(key));
            throw error;
        }
    };
    const close = () => {
        if (closed) return;
        closed = true;
        input.off('end', end);
        controller.abort();
        input.pause();
        input.setRawMode = setRawMode;
        input.setRawMode(wasRaw);
    };
    try {
        prompts.intro(text('title'), common);
        const names = ['简体中文', 'English', '繁體中文', '日本語', '한국어'];
        if (locales.includes(options.resumeLocale)) resume = await select('resumeSession', [true, false], value => text(value ? 'yes' : 'no'));
        if (!resume) index = locales.indexOf(await select('language', locales, value => names[locales.indexOf(value)]));
        navigationEnabled = true;
    } catch (error) {
        say('cancelled');
        close();
        throw error;
    }
    return { locale: locales[index], resume, signal: controller.signal, ask, multiline, say, select, multiselect, confirm, task, activity, text, errorText, password, close };
}
