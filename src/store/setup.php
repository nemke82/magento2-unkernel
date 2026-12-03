<?php
// Sets up a newly installed store in one run. Each bin/magento command would load the whole store again.
// It makes the same calls as those commands. Safe to run again. Reads JSON from standard input, so the
// two-factor secret is not on a command line.
use Magento\Catalog\Api\Data\ProductInterfaceFactory;
use Magento\Catalog\Api\ProductRepositoryInterface;
use Magento\Catalog\Model\Product\Attribute\Source\Status;
use Magento\Catalog\Model\Product\Type;
use Magento\Catalog\Model\Product\Visibility;
use Magento\Framework\App\Bootstrap;
use Magento\Framework\App\Cache\Manager as CacheManager;
use Magento\Framework\App\Config\ReinitableConfigInterface;
use Magento\Framework\App\Config\Storage\WriterInterface;
use Magento\Indexer\Model\Indexer\CollectionFactory;
use Magento\TwoFactorAuth\Api\UserConfigManagerInterface;
use Magento\TwoFactorAuth\Model\Provider\Engine\Google;
use Magento\User\Model\UserFactory;

require '/srv/store/app/bootstrap.php';
$om = Bootstrap::create(BP, $_SERVER)->getObjectManager();
$om->get(\Magento\Framework\App\State::class)->setAreaCode('adminhtml');
$products = $om->get(ProductRepositoryInterface::class);

$input = json_decode(stream_get_contents(STDIN), true, 8, JSON_THROW_ON_ERROR);

// No mail leaves the guest. Two-factor login stays on, unless a project turned its module off.
$config = $om->get(WriterInterface::class);
$tfa = $om->get(\Magento\Framework\Module\Manager::class)->isEnabled('Magento_TwoFactorAuth');
if ($tfa) {
    $config->save('twofactorauth/general/force_providers', Google::CODE);
}
$config->save('system/smtp/disable', '1');
$om->get(ReinitableConfigInterface::class)->reinit();

$user = $om->get(UserFactory::class)->create()->loadByUsername($input['adminUser']);
if (isset($input['adminPassword'])) {
    // An imported database: the sandbox's admin is made, or, if the store has one of that name, reset.
    if (!$user->getId()) {
        $role = $om->get(\Magento\Authorization\Model\ResourceModel\Role\CollectionFactory::class)->create()
            ->addFieldToFilter('role_type', 'G')->addFieldToFilter('parent_id', 0)
            ->addFieldToFilter('role_name', 'Administrators')->getFirstItem();
        if (!$role->getId()) {
            throw new RuntimeException('the store has no Administrators role to give the sandbox admin');
        }
        $user->setUserName($input['adminUser'])->setFirstName('Sandbox')->setLastName('Admin')
            ->setEmail('sandbox-admin@example.invalid')->setRoleId((int)$role->getId());
    }
    $user->setPassword($input['adminPassword'])->setIsActive(1)->setLockExpires(null)->setFailuresNum(0)->save();
    echo "admin ready\n";
}
if (!$user->getId()) {
    throw new RuntimeException('the admin user does not exist');
}
if ($tfa) {
    // As security:tfa:google:set-secret does.
    $om->get(Google::class)->setSharedSecret((int)$user->getId(), $input['totpSecret']);
    $om->get(UserConfigManagerInterface::class)->addProviderConfig(
        (int)$user->getId(),
        Google::CODE,
        [UserConfigManagerInterface::ACTIVE_CONFIG_KEY => true]
    );
} else {
    echo "two-factor login is off in this project\n";
}

foreach ($input['products'] as $row) {
    try {
        $products->get($row['sku']);
        continue;
    } catch (\Magento\Framework\Exception\NoSuchEntityException) {
    }
    $product = $om->get(ProductInterfaceFactory::class)->create();
    $product->setSku($row['sku'])->setName($row['name'])->setPrice($row['price'])->setUrlKey($row['sku'])
        ->setTypeId(Type::TYPE_SIMPLE)->setAttributeSetId($product->getDefaultAttributeSetId())
        ->setStatus(Status::STATUS_ENABLED)->setVisibility(Visibility::VISIBILITY_BOTH)
        ->setWebsiteIds([1])->setWeight(1)
        ->setStockData(['use_config_manage_stock' => 1, 'qty' => 100, 'is_in_stock' => 1]);
    $products->save($product);
    echo $row['sku'], "\n";
}

// As indexer:reindex and cache:flush do.
foreach ($om->get(CollectionFactory::class)->create()->getItems() as $indexer) {
    $indexer->reindexAll();
}
$caches = $om->get(CacheManager::class);
$caches->flush($caches->getAvailableTypes());
echo "done\n";
